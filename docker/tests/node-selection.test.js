'use strict';
// Storage/transaction node selection by proof-of-work (receptorReqNodeList in shardTreeObj.js and
// peerPaysObj.js). A reply whose proof does not verify, or a second reply from an address already chosen,
// must be ignored: it must neither be chosen nor end the selection early. Loads the real source files with
// the dependencies that are not in the repository replaced by stand-ins. No network, no containers.
//   node --test docker/tests/node-selection.test.js     (Node 18 or newer)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');
const Module = require('module');

// Both modules read their database config from the working directory when they load.
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'nodesel-'));
for (const f of ['dbconf', 'paysdbconf']) fs.writeFileSync(path.join(work, f), JSON.stringify({ user: 'u', pass: 'p' }));
process.chdir(work);
test.after(function () { process.chdir(os.tmpdir()); fs.rmSync(work, { recursive: true, force: true }); });

const SRC = path.join(__dirname, '..', '..', 'nodeJS', 'src');
const STUBS = path.join(__dirname, '..', 'stubs');

const fakeCon = {
  query(sql, a, b) { const cb = typeof a === 'function' ? a : b; if (cb) setImmediate(function () { cb(null, [], []); }); },
  connect(cb) { if (cb) cb(null); }, on() {}, ping(cb) { if (cb) cb(null); }, destroy() {}
};
const load = Module._load;
Module._load = function (req) {
  if (req === 'mysql' || req === 'mysql2') return { createConnection: function () { return fakeCon; }, createPool: function () { return fakeCon; } };
  if (req === 'elliptic') return { ec: function () {} };
  if (req === 'bitcoinjs-lib' || req === 'node-schedule') return {};
  if (/networkWebConsole/.test(req)) return { MkyWebConsole: class {} };
  if (/mkyDatef$|peerCrypt$|addslashes$/.test(req)) return load.call(this, path.join(STUBS, path.basename(req)), ...[].slice.call(arguments, 1));
  return load.apply(this, arguments);
};
// The modules start intervals when they load; do not let them keep the test process alive.
const setIv = global.setInterval;
global.setInterval = function () { const t = setIv.apply(this, arguments); if (t && t.unref) t.unref(); return t; };
const shardMod = require(path.join(SRC, 'shardTreeObj.js'));
const paysMod = require(path.join(SRC, 'peerPaysObj.js'));
global.setInterval = setIv;
Module._load = load;

// A cell whose network records broadcasts and whose proof check accepts a reply only when it has `valid: true`.
function makeCell(proto) {
  const net = new EventEmitter();
  net.sent = [];
  net.broadcast = function (m) { net.sent.push(m); };
  net.gpow = { doVerifyProof: function (r) { return r.valid === true; } };
  const cell = Object.create(proto);
  cell.net = net;
  return cell;
}
function reply(net, ip, valid) {
  const req = net.sent.find(function (m) { return m.req === 'sendNodeList'; });
  net.emit('mkyReply', { req: 'pNodeListGenIP', reqId: req.reqId, remIp: ip, valid: valid });
}
function stopped(net) { return net.sent.some(function (m) { return m.req === 'stopNodeGenIP'; }); }

const cases = [
  ['shardTree', shardMod.shardTreeObj.prototype, function (c) { return c.receptorReqNodeList({ shard: { nCopys: 3 } }); }, function (r) { return r; }],
  ['peerPays', paysMod.peerPaysObj.prototype, function (c) { return c.receptorReqNodeList({ trans: {} }); }, function (r) { return Array.from(r.keys()); }]
];

const quiet = console.log;
test.beforeEach(function () { console.log = function () {}; });
test.afterEach(function () { console.log = quiet; });

cases.forEach(function (c) {
  const name = c[0], proto = c[1], start = c[2], ips = c[3];

  test(name + ': a reply with an invalid proof is not chosen and does not end the selection', async function () {
    const cell = makeCell(proto);
    const p = start(cell);
    reply(cell.net, '10.0.0.9', false);
    assert.equal(stopped(cell.net), false, 'selection still running after an invalid proof');
    reply(cell.net, '10.0.0.1', true);
    reply(cell.net, '10.0.0.2', true);
    reply(cell.net, '10.0.0.3', true);
    assert.deepEqual(ips(await p), ['10.0.0.1', '10.0.0.2', '10.0.0.3']);
    assert.equal(stopped(cell.net), true);
  });

  test(name + ': a second reply from a chosen address does not end the selection', async function () {
    const cell = makeCell(proto);
    const p = start(cell);
    reply(cell.net, '10.0.0.1', true);
    reply(cell.net, '10.0.0.1', true);
    assert.equal(stopped(cell.net), false, 'selection still running after a duplicate');
    reply(cell.net, '10.0.0.2', true);
    reply(cell.net, '10.0.0.3', true);
    assert.deepEqual(ips(await p), ['10.0.0.1', '10.0.0.2', '10.0.0.3']);
  });

  test(name + ': replies after the selection is complete are not heard', async function () {
    const cell = makeCell(proto);
    const p = start(cell);
    ['10.0.0.1', '10.0.0.2', '10.0.0.3'].forEach(function (ip) { reply(cell.net, ip, true); });
    assert.equal(cell.net.listenerCount('mkyReply'), 0);
    assert.deepEqual(ips(await p), ['10.0.0.1', '10.0.0.2', '10.0.0.3']);
  });
});
