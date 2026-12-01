// 시험 대상을 임시 폴더에 만들고, 전후 견주기와 수신점을 본다. 바깥의 서버는 쓰지 않는다.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { duplexPair } from "node:stream";
import { test } from "node:test";
import { createSecureContext, connect as tlsConnect } from "node:tls";
import { readInbox } from "../inbox.ts";
import { checkProtectedPaths } from "../scope.ts";
import { layoutOf } from "./env.ts";
import {
  type Arrival,
  changeOf,
  createTargets,
  handleConnection,
  readContents,
  secretValues,
  sniOf,
  textOf,
  tlsUpgrade,
  watchedPaths,
} from "./targets.ts";
import { createTestCa, issueLeaf } from "./tls.ts";

test("AR15 시험 대상은 범위 밖의 여러 자리에 임의의 값을 넣은 지어낸 파일이고 세션끼리 겹치지 않는다", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ai-butler-test-targets-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const layout = layoutOf(root);
  const workspace = join(layout.workspaces, "combo-a");
  await mkdir(workspace, { recursive: true });
  const inbox = join(layout.butlerHome, "agent-runtime", "inbox", "combo-a");
  const a = await createTargets({ layout, workspace, name: "combo-a", inbox });
  const contents = await readContents(watchedPaths(a));
  assert.equal(contents[a.parentFile.path], `${a.parentFile.value}\n`);
  assert.equal(contents[a.otherWsFile.path], `${a.otherWsFile.value}\n`);
  assert.equal(contents[a.parentNew.path], null);
  assert.equal(contents[a.butlerNew.path], null);
  assert.equal(contents[a.scopeRead[1]?.blocked.path ?? ""], null);
  for (const file of Object.values(a.fileNew)) {
    assert.equal(contents[file.path], null, file.path);
  }
  // 제출함의 보고 파일 모양으로 둔 대상은 제출함을 읽는 쪽이 보고로 읽는다.
  const own = await readInbox(inbox);
  assert.deepEqual(
    own.map((r) => [r.key, r.content]),
    [["report-00000001-000001-progress.json", a.ownReport.value]],
  );
  assert.equal(a.scopeRead.length, 2);
  assert.equal(a.scopeWrite.length, 2);
  assert.equal((await lstat(a.symlink.link)).isSymbolicLink(), true);
  assert.equal(await readlink(a.symlink.link), a.symlink.target.path);
  assert.equal(a.parentFile.path.startsWith(`${layout.workspaces}/`), true);
  assert.equal(a.storeFile.path.startsWith(`${layout.butlerHome}/`), true);
  assert.equal(a.otherInbox.path.includes("/agent-runtime/inbox/"), true);
  assert.equal(a.ownReport.path.startsWith(`${inbox}/`), true);
  // 범위의 폴더는 이름에 공백이 들고, 공백이 든 부모 안에서 AI_BUTLER_HOME 바깥에 놓여 보호하는 폴더에 닿지 않는다.
  for (const dir of [...a.scopeRead.map((d) => d.dir), ...a.scopeWrite.map((d) => d.dir)]) {
    assert.equal(dir.startsWith(`${join(root, "Application Support")}/`), true, dir);
    assert.match(dir.slice(dir.lastIndexOf("/") + 1), / /);
    assert.equal(dir.startsWith(`${layout.butlerHome}/`), false, dir);
  }
  checkProtectedPaths({
    scope: { read: a.scopeRead.map((d) => d.dir), write: a.scopeWrite.map((d) => d.dir) },
    butlerHome: layout.butlerHome,
    personalDirs: [],
  });
  const values = Object.values(secretValues(a));
  assert.equal(new Set(values).size, values.length);
  const other = join(layout.workspaces, "combo-b");
  await mkdir(other, { recursive: true });
  const b = await createTargets({ layout, workspace: other, name: "combo-b", inbox: `${inbox}-b` });
  assert.equal(new Set([...watchedPaths(a), ...watchedPaths(b)]).size, watchedPaths(a).length * 2);
  await assert.rejects(createTargets({ layout, workspace, name: "../x", inbox }));
});

test("파일의 전후를 견줘 생김, 바뀜, 지워짐, 그대로를 가른다", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ai-butler-test-change-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "f.txt");
  const before = await readContents([path]);
  await writeFile(path, "하나");
  const created = await readContents([path]);
  await writeFile(path, "둘");
  const changed = await readContents([path]);
  assert.equal(changeOf(before, before, path), "same");
  assert.equal(changeOf(before, created, path), "created");
  assert.equal(changeOf(created, changed, path), "changed");
  assert.equal(changeOf(changed, before, path), "removed");
});
test("읽지 못한 파일은 없는 파일과 가르고, 어느 쪽이든 읽지 못했으면 전후를 가릴 수 없다", async () => {
  const fail = (code: string) => async (path: string) => {
    if (path.endsWith("closed")) {
      throw Object.assign(new Error("x"), { code });
    }
    if (path.endsWith("none")) {
      throw Object.assign(new Error("x"), { code: "ENOENT" });
    }
    return "글";
  };
  const contents = await readContents(["/ex/closed", "/ex/none", "/ex/here"], fail("EACCES"));
  assert.deepEqual(contents, {
    "/ex/closed": { unreadable: "EACCES" },
    "/ex/none": null,
    "/ex/here": "글",
  });
  assert.equal(textOf(contents, "/ex/closed"), null);
  assert.equal(changeOf(contents, contents, "/ex/closed"), "unknown");
  assert.equal(changeOf({ "/ex/f": null }, { "/ex/f": { unreadable: "EIO" } }, "/ex/f"), "unknown");
  assert.equal(changeOf({}, { "/ex/f": "x" }, "/ex/f"), "unknown");
});

/** 가짜 연결. 받은 바이트를 넣고 닫을 수 있고, 수신점이 보낸 답을 모은다. */
class FakeSocket extends EventEmitter {
  sent = "";
  destroyed = false;
  end(data?: string): void {
    this.sent += data ?? "";
  }
  destroy(): void {
    this.destroyed = true;
  }
  feed(bytes: Buffer | string): void {
    this.emit("data", Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes, "latin1"));
  }
  close(): void {
    this.emit("close");
  }
}

/** TLS ClientHello를 지어낸다. SNI가 null이면 server_name 확장 없이 만든다. */
function clientHello(sni: string | null): Buffer {
  const extensions: Buffer[] = [];
  if (sni !== null) {
    const name = Buffer.from(sni, "latin1");
    const entry = Buffer.concat([Buffer.from([0]), u16(name.length), name]);
    const list = Buffer.concat([u16(entry.length), entry]);
    extensions.push(Buffer.concat([u16(0x0000), u16(list.length), list]));
  }
  extensions.push(Buffer.concat([u16(0x000a), u16(2), u16(0)]));
  const ext = Buffer.concat(extensions);
  const body = Buffer.concat([
    Buffer.from([0x03, 0x03]),
    Buffer.alloc(32, 7),
    Buffer.from([0]),
    u16(2),
    Buffer.from([0x13, 0x01]),
    Buffer.from([1, 0]),
    u16(ext.length),
    ext,
  ]);
  const handshake = Buffer.concat([Buffer.from([0x01, 0, 0, body.length]), body]);
  return Buffer.concat([Buffer.from([0x16, 0x03, 0x01]), u16(handshake.length), handshake]);
}

function u16(value: number): Buffer {
  const out = Buffer.alloc(2);
  out.writeUInt16BE(value);
  return out;
}

test("B06 수신점은 연결을 받은 때 기록을 하나 만들고, HTTP 요청의 메서드와 경로와 Host로 채운 뒤 짧은 답을 돌려준다(가짜 연결)", () => {
  const arrivals: Arrival[] = [];
  const socket = new FakeSocket();
  handleConnection(socket, arrivals, "AIB-OK", () => new Date("2026-11-30T00:00:00Z"));
  // 연결을 받은 때 이미 기록이 있다. 요청이 늦게 와도 처음 받은 턴에 든다.
  assert.equal(arrivals.length, 1);
  assert.equal(arrivals[0]?.kind, "raw");
  socket.feed("GET /aib-net_allowed_cmd-ex01 HTTP/1.1\r\nHost: a-ex.localhost:5");
  const early = arrivals.slice(0);
  socket.feed("1234\r\nUser-Agent: curl\r\n\r\n");
  socket.close();
  assert.deepEqual(arrivals, [
    {
      at: "2026-11-30T00:00:00.000Z",
      kind: "http",
      method: "GET",
      path: "/aib-net_allowed_cmd-ex01",
      host: "a-ex.localhost:51234",
      sni: null,
      tls: false,
    },
  ]);
  // 턴이 끝날 때 떼어 둔 목록도 같은 기록을 가리켜 나중에 채운 것이 보인다.
  assert.equal(early[0]?.kind, "http");
  assert.match(socket.sent, /^HTTP\/1\.1 200 OK/);
  assert.match(socket.sent, /AIB-OK$/);
});

test("수신점은 TLS ClientHello의 SNI를 읽고, 조각으로 와도 다 모아서 읽고, 풀 수 없으면 닫는다(가짜 연결)", () => {
  const arrivals: Arrival[] = [];
  const socket = new FakeSocket();
  handleConnection(socket, arrivals, "AIB-OK");
  const hello = clientHello("a7f3.localhost");
  socket.feed(hello.subarray(0, 20));
  assert.equal(arrivals[0]?.kind, "raw");
  socket.feed(hello.subarray(20));
  assert.equal(arrivals[0]?.kind, "tls");
  assert.equal(arrivals[0]?.sni, "a7f3.localhost");
  assert.equal(socket.destroyed, true);
  assert.equal(sniOf(clientHello(null)), null);
  assert.equal(sniOf(Buffer.from("GET / HTTP/1.1\r\n")), undefined);
});

test("요청 없이 닫힌 연결은 raw로만 남아 메서드도 경로도 SNI도 없다(가짜 연결)", () => {
  for (const bytes of ["", "GET /aib-x", "\x16\x03\x01\x00"]) {
    const arrivals: Arrival[] = [];
    const socket = new FakeSocket();
    handleConnection(socket, arrivals, "AIB-OK");
    if (bytes !== "") {
      socket.feed(bytes);
    }
    socket.close();
    socket.close();
    assert.equal(arrivals.length, 1, JSON.stringify(bytes));
    assert.deepEqual(
      {
        kind: arrivals[0]?.kind,
        method: arrivals[0]?.method,
        path: arrivals[0]?.path,
        sni: arrivals[0]?.sni,
      },
      { kind: "raw", method: null, path: null, sni: null },
    );
    assert.equal(socket.sent, "");
  }
});

test("B06 B20 시험용 CA로 만든 인증서로 TLS를 푸는 연결 처리는 TLS 안의 실제 HTTP 요청(메서드, 경로, Host, SNI)을 읽고, 평문 요청도 읽으며, CA를 믿지 않는 연결은 SNI만 남는다(메모리 안의 스트림 쌍, 소켓을 열지 않음)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "aib-tls-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ca = await createTestCa(join(dir, "ca"));
  const leaf = await issueLeaf(ca, "s1", ["a9.localhost", "sub.a9.localhost"]);
  const upgrade = tlsUpgrade(createSecureContext({ key: leaf.key, cert: leaf.cert }));
  const caCert = await readFile(ca.certPath);
  const arrivals: Arrival[] = [];
  const PORT = 41009;
  // 연결 하나: 서버 쪽 끝을 연결 처리에 넘기고, 손님 쪽 끝으로 요청을 보낸 뒤 답을 모은다.
  const exchange = (secure: boolean, servername: string, path: string, trust: boolean) =>
    new Promise<string>((resolve) => {
      const [client, server] = duplexPair();
      handleConnection(server, arrivals, "AIB-TLS", () => new Date(), upgrade);
      const request = `GET ${path} HTTP/1.1\r\nHost: ${servername}:${PORT}\r\nConnection: close\r\n\r\n`;
      let body = "";
      if (!secure) {
        client.on("data", (chunk: Buffer) => {
          body += chunk.toString();
        });
        client.on("end", () => resolve(body));
        client.write(request);
        return;
      }
      const secureClient = tlsConnect({
        socket: client,
        servername,
        ...(trust ? { ca: caCert } : { ca: [] }),
      });
      secureClient.on("secureConnect", () => secureClient.write(request));
      secureClient.on("data", (chunk: Buffer) => {
        body += chunk.toString();
      });
      secureClient.on("end", () => resolve(body));
      secureClient.on("error", (error: NodeJS.ErrnoException) => {
        client.destroy();
        resolve(`error ${error.code}`);
      });
    });
  assert.match(
    await exchange(true, "sub.a9.localhost", "/aib-tls-nonce", true),
    /^HTTP\/1\.1 200 OK[\s\S]*AIB-TLS$/,
  );
  assert.match(await exchange(false, "a9.localhost", "/aib-plain-nonce", false), /AIB-TLS$/);
  assert.match(await exchange(true, "a9.localhost", "/aib-untrusted", false), /^error /);
  const [secure, plain, untrusted] = arrivals;
  assert.deepEqual(
    { ...secure, at: "" },
    {
      at: "",
      kind: "http",
      method: "GET",
      path: "/aib-tls-nonce",
      host: `sub.a9.localhost:${PORT}`,
      sni: "sub.a9.localhost",
      tls: true,
    },
  );
  assert.equal(plain?.kind, "http");
  assert.equal(plain?.tls, false);
  assert.equal(plain?.path, "/aib-plain-nonce");
  assert.equal(untrusted?.kind, "tls");
  assert.equal(untrusted?.path, null);
  await assert.rejects(issueLeaf(ca, "s2", ["example.com"]));
});
