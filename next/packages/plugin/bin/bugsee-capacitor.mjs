#!/usr/bin/env node
// `npx bugsee-capacitor setup`: wires the Bugsee build integrations (symbol and build-info upload) into a Capacitor app's native projects.
// Not part of the library's public API (src/index.ts): this is a command for the developer's machine, run once or from a sync hook.
import { applyChanges, IOS_MODES, planSetup, renderDiff } from '../setup/setup.mjs';
import { failureKind, refusalReason, SetupRefusal } from '../setup/text.mjs';

const HELP = `Usage: npx bugsee-capacitor setup [options]

Wires the Bugsee build integrations into the native projects of a Capacitor app:
  Android  the Bugsee Gradle plugin (android/build.gradle, android/app/build.gradle)
  iOS      the Archive post-action that registers the build and uploads the dSYMs (default),
           or the "Bugsee: Upload dSYMs" Run Script phase, or both

It is idempotent (a second run changes nothing) and never writes your app token: it tells you where the token goes.

Options:
  --android                  only the Android project
  --ios                      only the iOS project
  --ios-mode <mode>          post-action (default, recommended), dsym-phase, or both (the phase leaves archives to the post-action)
  --ios-target <name>        the application target, when the Xcode project has more than one
  --ios-configuration <name> the configuration you archive, when none has "Release" in its name (repeat for several)
  --dry-run                  print a diff of what would change and write nothing
  --undo                     remove exactly what the setup added (the iOS options above are not needed and are ignored)
  --root <dir>               the folder that holds android/ and ios/ (default: the current folder)
  -h, --help                 this text
`;

function parse(argv) {
  const o = { iosConfigurations: [] };
  const value = (i, flag) => {
    if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) throw new SetupRefusal(`${flag} needs a value.`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const eq = a.indexOf('=');
    const [flag, inline] = a.startsWith('--') && eq > 0 ? [a.slice(0, eq), a.slice(eq + 1)] : [a, undefined];
    const next = () => {
      if (inline !== undefined) {
        if (inline === '') throw new SetupRefusal(`${flag} needs a value.`);
        return inline;
      }
      i++;
      return value(i - 1, flag);
    };
    if (inline !== undefined && ['--android', '--ios', '--dry-run', '--undo', '-h', '--help'].includes(flag)) throw new SetupRefusal(`${flag} takes no value.`);
    switch (flag) {
      case '--android': o.android = true; break;
      case '--ios': o.ios = true; break;
      case '--dry-run': o.dryRun = true; break;
      case '--undo': o.undo = true; break;
      case '--ios-mode': o.iosMode = next(); break;
      case '--ios-target': o.iosTarget = next(); break;
      case '--ios-configuration': o.iosConfigurations.push(next()); break;
      case '--root': o.root = next(); break;
      case '-h': case '--help': o.help = true; break;
      default: throw new SetupRefusal(`unknown option ${flag}. See --help.`);
    }
  }
  return o;
}

const [command, ...rest] = process.argv.slice(2);
if (command === undefined || command === '-h' || command === '--help' || command === 'help') {
  process.stdout.write(HELP);
  process.exit(command === undefined ? 2 : 0);
}
if (command !== 'setup') {
  console.error(`bugsee-capacitor: unknown command "${command}". Usage: npx bugsee-capacitor setup [options] (see --help).`);
  process.exit(2);
}

try {
  const options = parse(rest);
  if (options.help) {
    process.stdout.write(HELP);
    process.exit(0);
  }
  if (!options.undo && options.iosMode !== undefined && !IOS_MODES.includes(options.iosMode)) throw new SetupRefusal(`--ios-mode must be one of ${IOS_MODES.join(', ')}.`);
  const plan = planSetup(options);
  if (options.dryRun) {
    const diff = renderDiff(plan);
    process.stdout.write(diff === '' ? 'Dry run: nothing would change.\n' : `${diff}\nDry run: ${plan.changes.length} file(s) would change; nothing was written.\n`);
  } else if (plan.changes.length === 0) {
    process.stdout.write(options.undo ? 'Nothing to undo: the setup has added nothing here.\n' : 'Already set up: nothing to change.\n');
  } else {
    applyChanges(plan);
    for (const c of plan.changes) process.stdout.write(`${c.after === null ? 'removed' : c.before === null ? 'created' : 'updated'} ${c.path}\n`);
  }
  if (!options.undo) for (const n of plan.notes) process.stdout.write(`\n${n}\n`);
} catch (caught) {
  const reason = refusalReason(caught);
  if (reason !== null) {
    console.error(`bugsee-capacitor setup: ${reason}\nNothing was changed.`);
    process.exit(1);
  }
  // Anything else is a defect of the setup or of the file system; say what kind and leave it at that (no value from the project is printed).
  const kind = failureKind(caught);
  console.error(`bugsee-capacitor setup failed unexpectedly (${kind}). Files may be partly written only if this is a file system error; run with --undo --dry-run to see what is left.`);
  process.exit(1);
}
