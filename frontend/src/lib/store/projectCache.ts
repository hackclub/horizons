import { writable, type Writable } from 'svelte/store';
import { api, type components } from '#lib/api/index.ts';

type ProjectResponse = components['schemas']['ProjectResponse'];

interface CacheEntry {
	data: ProjectResponse[];
	timestamp: number;
}

const CACHE_DURATION = 5 * 60 * 1000; // 5 minutes

// In-memory cache
let cache: Map<string, CacheEntry> = new Map();

export const projectsStore: Writable<{
	projects: ProjectResponse[];
	loading: boolean;
	error: string | null;
}> = writable({
	projects: [],
	loading: true,
	error: null,
});

export async function fetchProjects(forceRefresh = false) {
	const cacheKey = 'user-projects';
	const cached = cache.get(cacheKey);
	const now = Date.now();

	// Return cached data if still valid
	if (!forceRefresh && cached && now - cached.timestamp < CACHE_DURATION) {
		projectsStore.set({
			projects: cached.data,
			loading: false,
			error: null,
		});
		return cached.data;
	}

	try {
		projectsStore.update(s => ({ ...s, loading: true, error: null }));
		const { data, error } = await api.GET('/api/projects/auth');

		if (data && Array.isArray(data)) {
			const projects = data as ProjectResponse[];
			cache.set(cacheKey, { data: projects, timestamp: now });
			projectsStore.set({
				projects,
				loading: false,
				error: null,
			});
			return projects;
		} else {
			throw new Error('Invalid data format');
		}
	} catch (err) {
		const errorMsg = err instanceof Error ? err.message : 'Failed to load projects';
		projectsStore.set({
			projects: [],
			loading: false,
			error: errorMsg,
		});
		throw err;
	}
}

// Preload projects in background (non-blocking)
export function preloadProjects() {
	// Use microtask to avoid blocking UI
	queueMicrotask(() => {
		fetchProjects().catch(() => {
			// Silently fail for preload
		});
	});
}

// Clear cache on demand
export function invalidateCache() {
	cache.clear();
}

// Patch a single project's fields in both the live store and the cached entry.
// Used to propagate fresher values (e.g. live-computed Hackatime hours from
// the detail page) so they survive a subsequent cache-hit on `fetchProjects`.
export function patchProjectInCache(
	projectId: number,
	patch: Partial<ProjectResponse>,
) {
	const cacheKey = 'user-projects';
	const cached = cache.get(cacheKey);
	if (cached) {
		let changed = false;
		const data = cached.data.map(p => {
			if (p.projectId === projectId) {
				for (const key of Object.keys(patch) as (keyof ProjectResponse)[]) {
					if (p[key] !== patch[key]) {
						changed = true;
						break;
					}
				}
				return { ...p, ...patch };
			}
			return p;
		});
		if (changed) cache.set(cacheKey, { ...cached, data });
	}
	projectsStore.update(s => {
		let changed = false;
		const projects = s.projects.map(p => {
			if (p.projectId === projectId) {
				for (const key of Object.keys(patch) as (keyof ProjectResponse)[]) {
					if (p[key] !== patch[key]) {
						changed = true;
						break;
					}
				}
				return { ...p, ...patch };
			}
			return p;
		});
		return changed ? { ...s, projects } : s;
	});
}
