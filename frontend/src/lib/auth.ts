import { api } from '#lib/api/index.ts';

export async function requireAuth() {
	const response = await api.GET('/api/user/auth/me');
	if (!(response.data as { hcaId?: string } | undefined)?.hcaId) {
		window.location.href = '/';
		return false;
	}
	return true;
}
