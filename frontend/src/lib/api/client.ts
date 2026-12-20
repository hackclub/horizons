import createClient from 'openapi-fetch';
import type { paths } from './schema';
import { PUBLIC_API_URL } from '$app/env/public';

const getBaseUrl = () => {
	return PUBLIC_API_URL || 'http://localhost:3002';
};

export const api = createClient<paths>({
	baseUrl: getBaseUrl(),
	credentials: 'include'
});
