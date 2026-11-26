import type { ClientInit } from '@sveltejs/kit/hooks';
import { installLogoutBufferCleanup } from '#lib/client/logout-buffers.ts';

export const init: ClientInit = () => {
	installLogoutBufferCleanup();
};
