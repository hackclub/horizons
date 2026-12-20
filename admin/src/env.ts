import { defineEnvVars } from '@sveltejs/kit/env';

export const variables = defineEnvVars({
	PUBLIC_AIRTABLE_BASE_ID: { public: true, schema: (input) => input },
	PUBLIC_AIRTABLE_TABLE_ID: { public: true, schema: (input) => input },
	PUBLIC_AIRTABLE_VIEW_ID: { public: true, schema: (input) => input },
	PUBLIC_API_URL: { public: true, schema: (input) => input }
});
