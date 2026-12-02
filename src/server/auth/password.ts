import { hash, verify } from '@node-rs/argon2';

// @node-rs/argon2 defaults to argon2id.
export const hashPassword = (pw: string) => hash(pw);

export async function verifyPassword(passwordHash: string, pw: string): Promise<boolean> {
	try {
		return await verify(passwordHash, pw);
	} catch {
		return false;
	}
}

let dummy: Promise<string> | undefined;
/** Verify against a throwaway hash so unknown usernames take as long as wrong passwords. */
export const burnVerify = async (pw: string) => {
	dummy ??= hashPassword('landfallhq-timing-equalizer');
	await verifyPassword(await dummy, pw);
	return false;
};
