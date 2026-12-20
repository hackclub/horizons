<script lang="ts">
	import { goto } from '$app/navigation';
	import HackatimeLinkButton from '#lib/components/HackatimeLinkButton.svelte';
	import { api, type components } from '#lib/api/index.ts';
	import { FormField, FormTextarea, FormSelect, FileUpload, FormCard, FormError, FormSubmitButton } from '#lib/components/form/index.ts';
	import { invalidateAllProjectCaches } from '#lib/store/projectDetailCache.ts';
	import { userStore } from '#lib/store/userCache.ts';
	import BackButton from '#lib/components/BackButton.svelte';

	type ProjectType = components['schemas']['CreateProjectDto']['projectType'];

	const projectTypes = [
		{ label: 'Windows Playable', value: 'windows_playable' },
		{ label: 'Mac Playable', value: 'mac_playable' },
		{ label: 'Linux Playable', value: 'linux_playable' },
		{ label: 'Web Playable', value: 'web_playable' },
		{ label: 'Cross-Platform Playable', value: 'cross_platform_playable' },
		{ label: 'Hardware', value: 'hardware' },
		{ label: 'Mobile App', value: 'mobile_app' },
	];

	let title = $state('');
	let projectType = $state<ProjectType>('web_playable');
	let description = $state('');
	let submitting = $state(false);
	let errorMsg = $state<string | null>(null);
	let mediaUrl = $state<string | null>(null);
	let mediaPreview = $state<string | null>(null);
	let hackatimeLinked = $state(false);

	userStore.load();
	let agedOut = $derived($userStore.loaded && $userStore.agedOut);

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			goto('/app/projects');
		}
	}

	async function handleSubmit() {
		if (!title.trim() || !description.trim() || !hackatimeLinked) {
			errorMsg = 'Title, description, and Hackatime link are required';
			return;
		}

		submitting = true;
		errorMsg = null;

		const { data, response } = await api.POST('/api/projects/auth', {
			body: {
				projectTitle: title.trim(),
				projectType,
				projectDescription: description.trim(),
				screenshotUrl: mediaUrl || undefined,
			},
		});

		if (data && 'projectId' in data) {
			// Invalidate all caches since we created a new project
			invalidateAllProjectCaches();
			goto(`/app/projects/${data.projectId}`);
		} else {
			let message = response.statusText || 'An unknown error occurred';
			try {
				const body = await response.json();
				if (body?.message) message = Array.isArray(body.message) ? body.message.join(', ') : body.message;
			} catch {}
			errorMsg = `Failed to create project: ${message}`;
		}

		submitting = false;
	}
</script>

<svelte:window onkeydown={handleKeydown} />

<div class="relative size-full">
	{#if agedOut}
		<FormCard title="Create New Project" width="w-130">
			<div class="flex flex-col gap-2 w-full">
				<p class="text-sm opacity-80">
					You've aged out of Hack Club, so you can't start new projects here.
				</p>
				<p class="text-sm opacity-80">
					You can still finish and ship the projects you created before your 19th birthday, and spend your hours in the shop.
				</p>
			</div>
		</FormCard>
	{:else}
	<FormCard title="Create New Project" width="w-130">
		<div class="flex flex-col gap-2 w-full">
			<FormField label="Title" id="title" placeholder="Horizons" maxlength={30} bind:value={title} />
			<FormSelect label="Project Type" id="project-type" options={projectTypes} bind:value={projectType} />
			<FormTextarea label="Description" id="description" placeholder="Describe what your project does..." maxlength={500} bind:value={description} />
			<FileUpload label="Screenshot" bind:mediaUrl bind:mediaPreview onerror={(msg) => errorMsg = msg} />

			<FormField label="Hackatime Link" id="hackatime-link">
				<HackatimeLinkButton bind:linked={hackatimeLinked} />
			</FormField>
		</div>

		<div class="flex flex-col gap-2 w-full mt-4">
			<FormError message={errorMsg} />
			<FormSubmitButton label="CREATE PROJECT" loadingLabel="CREATING..." onclick={handleSubmit} loading={submitting} />
		</div>
	</FormCard>
	{/if}

	<BackButton onclick={() => goto('/app/projects')} />
</div>
