import fs from 'node:fs';
import { stateRoot } from '../src/fnj/standard11.mjs';
import { initialize, panels, pinSourceVoice, pinVoice, status, update } from '../src/fnj/coordinator.mjs';

function run([op, user, project, file, dir, base]) {
  const root = stateRoot();
  const read = f => JSON.parse(fs.readFileSync(f, 'utf8'));
  switch (op) {
    case 'init': return initialize(root, read(user), project);
    case "panels": return panels(root, user, project, read(file));
    case 'bind': return pinSourceVoice(root, user, project, read(file));
    case 'voice': return pinVoice(root, user, project, read(file));
    case 'status': return status(root, user, project, file);
    case 'claim': return update(root, user, project, op, { unit: file, owner: dir, base: Number(base) });
    case 'handoff': case 'submit': case 'reject': case 'review': case 'approve': case 'rollback':
      return update(root, user, project, op, read(file), dir);
    default: throw new Error('Use init, panels, status, bind, voice, claim, handoff, submit, reject, review, approve or rollback. See docs/FNJ_COORDINATOR.md');
  }
}
try { console.log(JSON.stringify(await run(process.argv.slice(2)), null, 2)); }
catch (e) { console.error(e.message); process.exitCode = 1; }
