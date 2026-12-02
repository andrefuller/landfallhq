import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createUser, resetPassword, userCount } from './auth/users.js';
import { loadConfig } from './config.js';
import { manualName, runBackup } from './data/backup.js';
import { openDb } from './db/client.js';

export type CliIo = {
	readPassword(prompt: string): Promise<string>;
	out(s: string): void;
	err(s: string): void;
};

const USAGE = `usage: landfall <command>
  user:create --username <name> [--password-stdin]
  user:reset-password --username <name> [--password-stdin]
  user:status
  backup [label]   online backup into BACKUP_DIR (landfallhq-DATE-pre-LABEL.tgz, default label manual)`;

export async function runCli(argv: string[], io: CliIo, env = process.env): Promise<number> {
	const { positionals, values } = parseArgs({
		args: argv,
		allowPositionals: true,
		strict: false,
		options: { username: { type: 'string' }, 'password-stdin': { type: 'boolean' } },
	});
	const cmd = positionals[0];
	if (cmd === 'backup') return backupCommand(positionals[1], io, env);
	const username = typeof values.username === 'string' ? values.username : undefined;
	if (!['user:create', 'user:reset-password', 'user:status'].includes(cmd ?? '')) {
		io.err(USAGE);
		return 2;
	}
	try {
		const db = openDb(loadConfig(env).databasePath);
		if (cmd === 'user:status') {
			io.out(`users: ${userCount(db)}`);
			return 0;
		}
		if (!username) {
			io.err(USAGE);
			return 2;
		}
		const password = await io.readPassword('Password: ');
		if (!values['password-stdin'] && (await io.readPassword('Confirm password: ')) !== password) {
			io.err('passwords do not match');
			return 1;
		}
		if (cmd === 'user:create') {
			await createUser(db, username, password);
			io.out(`created user ${username}`);
		} else {
			await resetPassword(db, username, password);
			io.out(`password reset for ${username}`);
		}
		return 0;
	} catch (e) {
		io.err(e instanceof Error ? e.message : String(e));
		return 1;
	}
}

async function backupCommand(label: string | undefined, io: CliIo, env: NodeJS.ProcessEnv) {
	if (label !== undefined && !/^[a-z0-9-]{1,40}$/.test(label)) {
		io.err('label must be 1-40 characters: a-z, 0-9 and -');
		return 2;
	}
	try {
		const config = loadConfig(env);
		const deps = { db: openDb(config.databasePath), config };
		const { file } = await runBackup(deps, manualName(deps, label ?? 'manual'));
		io.out(file);
		return 0;
	} catch (e) {
		io.err(e instanceof Error ? e.message : String(e));
		return 1;
	}
}

function terminalIo(fromStdin: boolean): CliIo {
	if (fromStdin) {
		const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
		return {
			readPassword: async () => (await lines.next()).value ?? '',
			out: console.log,
			err: console.error,
		};
	}
	return {
		readPassword: (prompt) =>
			new Promise((resolve) => {
				const rl = createInterface({
					input: process.stdin,
					output: process.stdout,
					terminal: true,
				});
				// Mute echo: only the prompt itself is written.
				const write = (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput;
				(rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s) => {
					if (s.includes(prompt)) write.call(rl, s);
				};
				rl.question(prompt, (answer) => {
					rl.close();
					process.stdout.write('\n');
					resolve(answer);
				});
			}),
		out: console.log,
		err: console.error,
	};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const argv = process.argv.slice(2);
	runCli(argv, terminalIo(argv.includes('--password-stdin'))).then((code) => process.exit(code));
}
