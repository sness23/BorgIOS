# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

BorgIOS is an experimental peer-to-peer "network operating system" in plain Node.js (CommonJS, no build step, no bundler). Upstream is `bitmonky/BorgIOS`; this checkout (`sness23/BorgIOS`) receives contributor PRs. The user-facing client (BorgHUI / BorgHUIConduit) lives in a separate repo (`bitmonky/borgHUI`).

There is no root `package.json`. The only npm manifest is `docker/package.json` (exact-pinned deps: `elliptic`, `bitcoinjs-lib`, `mysql`, `mysql2`, `node-schedule`, `axios`, `selfsigned`).

## Commands

Unit tests (Node's built-in runner, no network/containers, no `npm install` needed):

```
node --test docker/tests/*.test.js          # all tests
node --test docker/tests/guard.test.js      # one file
node --test --test-name-pattern="normalize" docker/tests/guard.test.js   # one test
```

`node --test docker/tests/` (directory form, as written in some test headers) fails on Node 22; use the glob.

Docker (run from `docker/`; build context is the repo root):

```
docker compose up -d                                   # db + node1 (single cronoTreeCell)
docker compose --profile testnet up -d                 # 3-node time-cell tree
docker compose --profile shardnet up -d                # 3-node shardTreeCell network
docker compose exec node1 node /opt/borgios/bin/probe.js
docker compose exec shard2 node /opt/borgios/bin/shardclient.js test 198.51.100.22 198.51.100.23 100000
docker compose down -v                                 # wipe keys, DB, secrets
```

`docker/TEST-PLAN.md` is the manual acceptance checklist; `docker/README-docker.md` documents profiles, env vars (`docker/.env.example`) and the security model. `nodeJS/test/mailtree/` is a separate 4-cell docker lab for mailTree (`./run.sh fresh`, plan in `TESTPLAN.md`).

Production installs use `installers/*_debian.sh` (root, pm2, host MariaDB) — not used for development.

## Architecture

**Cells.** Every service is a "cell": a standalone process launched as `node <name>Cell.js` from `nodeJS/src/`. A `*Cell.js` file is a thin launcher that:
1. sets `process.title` (the cell/tree name),
2. reads TLS from relative `keys/privkey.pem` / `keys/fullchain.pem`,
3. defines its "DNA" `borg = {netPort, recpPort, monPort, maxChildren, netName}` (fixed ports per cell type, see `docs/protocol/08-constants-and-ports.md`),
4. constructs `PeerTreeNet` from `peerTree.js`, then the cell's `*Obj` and `*Receptor` from the matching `*Obj.js`,
5. wires network events (`mkyReq`, `bcastMsg`, `mkyReply`, `xhrFail`) to the cell object's `handleReq/handleBCast/handleReply/handleXhrError`.

Application logic lives in the paired `*Obj.js` (e.g. `shardTreeCell.js` → `shardTreeObj.js`). Each cell type forms its own independent tree on its `netPort`; clients reach it only through the receptor on `recpPort` (`ptreeReceptorObj.js` base class); `monPort` serves `networkWebConsole.js`.

**`peerTree.js`** (~7k lines) is the shared base for every cell: EC (secp256k1) identity, signed/timestamped message stamping, HTTPS transport, join/whitelist, broadcast tree maintenance and repair, network time correction (`peerTCorrection` software offset overriding `Date.now()`), and `DStreamMgrObj.js` binary shard streaming. A change here affects every cell.

**Persistence.** Cells use MariaDB via `shellFarmerDB.js`, which hard-codes `127.0.0.1:3306` and reads credentials from a relative `shellfarmerdbconf` file. Schemas are in `mySQLTemplates/*.sql` (`shellFarmer.sql` is missing statement terminators after all but its last statement; docker and the mailtree lab patch around this). Cells write relative paths (`keys/`, `DStream/`, `ftree/`, `<title>NodeErrors.log`), so the working directory matters.

**Missing upstream modules.** `peerCrypt`, `mkyDatef`, `addslashes` and the monitor console's original source are required but not in the repo. `docker/stubs/` provides stand-ins; tests that load upstream files (e.g. `shard-delete-file.test.js`) inject these stubs plus fake DB/network via `Module` hooks rather than real dependencies.

**Other directories.** `borgApache/` is a PHP gateway that serves Borg files/receptor access over Apache. `LLMServiceNodes/`, `installers/`, `updaterScripts/` are deployment helpers. `docs/protocol/` is a draft, implementation-independent wire-protocol spec (PeerTree, time, shards, tokens) derived from the code — keep it consistent when changing on-the-wire behaviour, and record ambiguities in `09-open-questions.md`.

## Docker layer conventions

The `docker/` setup deliberately never edits upstream files in `nodeJS/src/`:
- The image copies only the upstream files a cell needs (see `docker/Dockerfile`), into a read-only tree; cwd is a tmpfs `/peerTree`.
- `docker/bin/preload.js` is loaded with `node --require` and adds the 127.0.0.1:3306 → DB container forwarder, the connection guard (`bin/guard.js`) for receptor/console ports, and test-only clock skew.
- Build-time fixes for upstream bugs go in `docker/patches/` as exact-match patchers that fail the build if the target changed unexpectedly, and should be removed once upstream is fixed.
- Containers are non-root, no published ports, internal networks only; `docker/tests/` and `TEST-PLAN.md` check these properties. Preserve them.

Fixes to upstream behaviour itself are made directly in `nodeJS/src/` (recent PRs do this), ideally with a `docker/tests/*.test.js` that loads the real source file with stubbed dependencies.
