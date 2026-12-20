import { error, redirect } from '@sveltejs/kit';
import * as yaml from 'js-yaml';
import type { EventConfig } from '#lib/events/types.ts';
import eventsRaw from '#lib/events/events.yaml?raw';

import type { PageServerLoad } from './$types';

const events = yaml.load(eventsRaw) as Record<string, EventConfig>;

export const load: PageServerLoad = ({ params }) => {
	const { eventname } = params;

	if (eventname === 'nexus') {
		throw redirect(302, 'https://nexus.hackclub.com', { external: true });
	}

	const config = events[eventname];
	if (!config) {
		throw error(404, `Event "${eventname}" not found`);
	}

	return { config, eventname };
};
