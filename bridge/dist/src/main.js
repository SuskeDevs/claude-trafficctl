// The bridge: the helper process that will hold the Codex connection.
// For now it prints its name and version, then exits.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
// The version is the one in package.json. The search walks up from this file,
// so it works from bridge/dist/src (compiled) and from bridge/src (run as .ts).
function packageVersion() {
    let dir = dirname(fileURLToPath(import.meta.url));
    for (;;) {
        const file = join(dir, 'package.json');
        if (existsSync(file)) {
            const { version } = JSON.parse(readFileSync(file, 'utf8'));
            return version;
        }
        const parent = dirname(dir);
        if (parent === dir) {
            throw new Error('no package.json above the bridge');
        }
        dir = parent;
    }
}
process.stdout.write(`${JSON.stringify({ name: 'codex-swarm-bridge', version: packageVersion() })}\n`);
