import { defineEnvVars } from '@sveltejs/kit/env';

export const variables = defineEnvVars({
	PUBLIC_ENABLE_ONBOARDING: { public: true, schema: (input) => input },
	PUBLIC_API_URL: { public: true, schema: (input) => input }
});
