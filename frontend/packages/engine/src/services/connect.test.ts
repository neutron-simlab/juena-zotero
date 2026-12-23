import assert from "node:assert/strict";
import { test } from "node:test";
import { BlabladorConnection, TOKEN_SERVICE_URL } from "./connect.ts";

const STARTED = {
  request_id: "secret-request", user_code: "WDJB-MJH7", approve_url: `${TOKEN_SERVICE_URL}/key-requests/WDJB-MJH7`, expires_in: 600, interval: 2,
};
const json = (body: unknown, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });

/** A connection whose service gives `answers` in order (an Error: the network fails), then stays pending. */
function connecting(answers: (Response | Error)[], save?: (key: string) => Promise<void>) {
  const sent: { url: string; init: RequestInit }[] = [];
  const saved: string[] = [];
  const waits: number[] = [];
  let clock = 0;
  const connection = new BlabladorConnection({
    fetch: async (url, init) => {
      sent.push({ url: String(url), init: init! });
      const answer = answers.shift() ?? json({ status: "pending" });
      if (answer instanceof Error) throw answer;
      return answer;
    },
    save: save ?? (async (key) => void saved.push(key)),
    device: "laptop",
    now: () => clock,
    sleep: async (ms) => {
      waits.push(ms / 1000);
      clock += ms;
      await new Promise((resolve) => setImmediate(resolve));
    },
  });
  const settled = async () => {
    while (connection.state.step === "waiting") await new Promise((resolve) => setImmediate(resolve));
    return connection.state;
  };
  return { connection, sent, saved, waits, settled };
}

test("connect: shows the code, waits as asked, and saves the approved key once", async () => {
  const { connection, sent, saved, waits, settled } = connecting([
    json(STARTED, 201), json({ status: "pending" }), json({}, 429, { "Retry-After": "7" }), json({}, 503), new TypeError("offline"),
    json({ status: "approved", token: "new-key", name: "x", expires_at: "2027-12-23" }),
  ]);
  const waiting = await connection.start();
  // The secret request id never leaves the engine.
  assert.deepEqual(waiting, { step: "waiting", user_code: STARTED.user_code, approve_url: STARTED.approve_url });
  const done = await settled();
  assert.equal(done.step === "idle" && done.ok, true);
  assert.ok(!JSON.stringify(done).includes("new-key"));
  assert.deepEqual(saved, ["new-key"]);
  assert.deepEqual(waits, [2, 2, 7, 7, 7]);
  assert.deepEqual([...new Set(sent.map((s) => s.url))], [`${TOKEN_SERVICE_URL}/api/v1/key-requests`, `${TOKEN_SERVICE_URL}/api/v1/key-requests/poll`]);
  assert.ok(sent.every((s) => s.init.redirect === "error" && s.init.credentials === "omit"));
  assert.equal(JSON.parse(String(sent[0].init.body)).name, "JüNA-Zotero (laptop)");
  assert.deepEqual(JSON.parse(String(sent[1].init.body)), { request_id: "secret-request" });
});

test("connect: a declined, expired, refused or unanswered request ends without a key", async () => {
  const cases: [Response[], RegExp][] = [
    [[json({ status: "denied" })], /declined/],
    [[json({ status: "expired" })], /expired/],
    [[json({}, 404)], /refused/],
    [[json({ status: "approved", token: "not a key" })], /refused/],
    [[], /expired/], // pending until the deadline
  ];
  for (const [answers, message] of cases) {
    const { connection, saved, settled } = connecting([json(STARTED, 201), ...answers]);
    await connection.start();
    const done = await settled();
    assert.equal(done.step === "idle" && done.ok, false);
    assert.match((done as { message: string }).message, message);
    assert.deepEqual(saved, []);
  }
});

test("connect: a key Zotero cannot save is reported", async () => {
  const { connection, settled } = connecting([json(STARTED, 201), json({ status: "approved", token: "k" })], async () => {
    throw new Error("locked");
  });
  await connection.start();
  assert.match(((await settled()) as { message: string }).message, /password store.*locked/);
});

test("connect: a cancelled request saves nothing, also when it was approved meanwhile", async () => {
  const { connection, saved, sent } = connecting([json(STARTED, 201), json({ status: "approved", token: "late" })]);
  await connection.start();
  connection.cancel();
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([connection.state, saved, sent.length], [{ step: "idle" }, [], 1]);
});

test("connect: a service that is down, busy or answers with another address starts nothing", async () => {
  const cases: [Response | Error, number][] = [
    [new TypeError("offline"), 502],
    [json({}, 500), 502],
    [json({}, 429), 429],
    [json({ ...STARTED, approve_url: "https://evil.example/key-requests/WDJB-MJH7" }, 201), 502],
    [json({ ...STARTED, interval: "2" }, 201), 502],
  ];
  for (const [answer, status] of cases) {
    const { connection } = connecting([answer]);
    await assert.rejects(connection.start(), (error: { status?: number }) => error.status === status);
    assert.deepEqual(connection.state, { step: "idle" });
  }
});
