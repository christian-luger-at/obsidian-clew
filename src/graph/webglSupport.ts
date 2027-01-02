import { setIcon } from 'obsidian';

/**
 * Whether sigma can draw here at all: it needs WebGL 2 plus an
 * extension for rendering into float textures, and throws from its
 * constructor without either. That happens on real machines - hardware
 * acceleration turned off, a blocked graphics driver, a sandboxed Linux
 * install (GitHub issue #42).
 */
export function supportsGraphRendering(): boolean {
	const gl = createEl('canvas').getContext('webgl2');
	if (!gl) return false;
	const supported = gl.getExtension('EXT_color_buffer_float') !== null;
	// Browsers only keep a limited number of contexts alive and drop the
	// oldest ones beyond that, which would be a graph that's still on screen.
	gl.getExtension('WEBGL_lose_context')?.loseContext();
	return supported;
}

/** Explains a missing graph in place of it, using the same card as GraphPane's empty states. */
export function showGraphRenderingUnsupported(containerEl: HTMLElement): void {
	containerEl.addClass('clew-graph-view');
	const cardEl = containerEl.createDiv({ cls: 'clew-empty-state' }).createDiv({ cls: 'clew-empty-state-card' });
	setIcon(cardEl.createDiv({ cls: 'clew-empty-state-icon' }), 'monitor-x');
	cardEl.createDiv({ cls: 'clew-empty-state-heading', text: "The graph can't be drawn on this device" });
	cardEl.createDiv({
		cls: 'clew-empty-state-sub',
		text: 'Clew needs WebGL 2, which is not available here. On desktop, check that hardware acceleration is turned on in Obsidian\'s appearance settings, then restart Obsidian.',
	});
}
