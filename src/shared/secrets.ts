export const SECRET_NAMES = [
	'anthropic_api_key',
	'openai_api_key',
	'openrouter_api_key',
	'gmail_oauth',
	'google_client_secret',
	'ntfy_token',
	'dol_nys_id',
	'dol_ssn_last4',
] as const;
export type SecretName = (typeof SECRET_NAMES)[number];
