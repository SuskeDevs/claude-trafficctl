// Starts the bridge for the plugin (plan 7.1): main runs detached with stdout
// and stderr appended to bridge.log. Once the socket accepts (5 s at most) this
// prints { pid, socket, version } and exits 0; else it exits 1 with the log's last lines.
import { spawn } from 'node:child_process';
import { mkdirSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { accepts, ARGS, packageVersion } from './main.js';
function stop(code, text) {
    process.stderr.write(`${text}\n`);
    process.exit(code);
}
const { socket, 'state-dir': stateDir } = parseArgs({ options: ARGS }).values;
if (!socket || !stateDir)
    stop(2, 'usage: launch.js --socket S --session ID --state-dir D');
if (await accepts(socket))
    stop(1, `a bridge already answers on ${socket}`);
mkdirSync(stateDir, { recursive: true, mode: 0o700 });
const logFile = join(stateDir, 'bridge.log');
const main = fileURLToPath(import.meta.url).replace(/launch(\.[jt]s)$/, 'main$1');
const out = openSync(logFile, 'a');
const child = spawn(process.execPath, [main, ...process.argv.slice(2)], { detached: true, stdio: ['ignore', out, out] });
child.unref();
let exited;
child.once('exit', (code, signal) => { exited = signal ?? `code ${String(code)}`; });
const deadline = Date.now() + 5000;
while (Date.now() < deadline && exited === undefined) {
    if (await accepts(socket)) {
        process.stdout.write(`${JSON.stringify({ pid: child.pid, socket, version: packageVersion() })}\n`);
        process.exit(0);
    }
    await sleep(50);
}
// Not up in time: stop it by its PID, so no half-started bridge stays behind.
if (exited === undefined && child.pid !== undefined)
    process.kill(child.pid, 'SIGKILL');
const tail = readFileSync(logFile, 'utf8').trimEnd().split('\n').slice(-20).join('\n');
stop(1, `the codex-swarm bridge did not start (${exited ?? 'no socket in 5 s'}). Last lines of ${logFile}:\n${tail}`);
