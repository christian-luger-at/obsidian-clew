import Graph from 'graphology';
import type { Attributes } from 'graphology-types';
import Sigma from 'sigma';
import { layerImage } from '@sigma/node-image';
import { extremityArrow, type EdgeExtremity, type FragmentLayer } from 'sigma/rendering';
import { DEFAULT_STYLES } from 'sigma/types';
import { GeneratedGraph } from './generateGraph';

const GRAPH_COLOR = '#7c3aed';
const IMAGE_NODE_COLOR = '#f59e0b';

/**
 * How much of a node's own radius the outer ring layer, and the gap layer
 * just inside it, each claim - GitHub backlog item 6 follow-up:
 * "Kennzeichnen die ausgeschlossenen Knoten. Geht ein Ring um den Kreis?",
 * then "Ist es möglich zwischen dem roten Ring und dem Knoten einen
 * Abstand zu haben?" Three concentric discs (drawn by
 * layerRing() below), not a real CSS "border" - outer
 * ring, then a gap band, then the node's own fill, each colored by its own
 * per-node attribute (`borderColor`/`gapColor`/`color`). GraphPane sets
 * `borderColor` and `gapColor` to match the node's own fill for every
 * ordinary note - all three discs then paint the same color, no visible
 * ring *or* gap, indistinguishable from a plain circle - and to
 * theme.ts's excludedBorderColor/backgroundColor for a note excluded from
 * Find-path, making both bands visible: an accent ring with a gap of
 * canvas-background color between it and the note's own dot. Both sizes
 * stay fixed constants, not attribute-driven - only presence/color needs
 * to vary per node, not thickness.
 */
const EXCLUDED_RING_RELATIVE_SIZE = 0.14;
const EXCLUDED_RING_GAP_RELATIVE_SIZE = 0.12;

/**
 * Paints those three discs. Not @sigma/node-border's layerBorder(), which
 * does the same but skips any band thinner than 2px - at the sizes notes
 * usually have on screen that's every ring, so an excluded/focused/active
 * note looked like any other until zoomed in. Each band is kept at least one
 * pixel wide here instead.
 */
function layerRing(): FragmentLayer {
	const colorAttribute = (name: string, source: string) => ({
		name,
		source,
		size: 4 as const,
		type: WebGL2RenderingContext.UNSIGNED_BYTE,
		normalized: true,
	});
	return {
		name: 'ring',
		uniforms: [],
		attributes: [colorAttribute('ringColor', 'borderColor'), colorAttribute('gapColor', 'gapColor'), colorAttribute('fillColor', 'color')],
		// context.sdf is the distance to the node's outline (negative
		// inside), context.shapeSize its radius and context.aaWidth one
		// pixel, all in the same unit.
		glsl: `
vec4 layer_ring(vec4 ringColor, vec4 gapColor, vec4 fillColor) {
	float depth = -context.sdf;
	float ringEnd = max(${EXCLUDED_RING_RELATIVE_SIZE} * context.shapeSize, context.aaWidth);
	float gapEnd = ringEnd + max(${EXCLUDED_RING_GAP_RELATIVE_SIZE} * context.shapeSize, context.aaWidth);
	float blur = 0.5 * context.aaWidth;
	vec4 color = mix(ringColor, gapColor, smoothstep(ringEnd - blur, ringEnd + blur, depth));
	return mix(color, fillColor, smoothstep(gapEnd - blur, gapEnd + blur, depth));
}
`,
	};
}

/**
 * sigma compiles one single program for every node, out of a stack of layers
 * painted in order: the ring/gap/fill discs first, then the cover image on
 * top. A node without an `image` is transparent in that second layer, so
 * real notes and ghost nodes only show the discs, while a loaded cover image
 * covers them entirely - ring included. That's an accepted gap, not a goal:
 * excluding a cover-image note from Find-path still works exactly the same,
 * it just won't visibly ring on the graph.
 *
 * A factory, not a constant: layerImage() owns a texture manager, which must
 * not be shared between two renderers (an embed next to the main view).
 */
function createNodeLayers() {
	return [layerRing(), layerImage({ imageAttribute: 'image' })];
}

/**
 * Every size the "Arrow size" slider offers (graphPane.ts's
 * EDGE_ARROW_SIZE_SLIDER reads these same constants). sigma bakes an
 * arrowhead's proportions into its edge shader when the renderer is created
 * and can't change them afterwards, so instead of recreating the renderer on
 * every slider move, all sizes are compiled in up front as separate
 * extremities and each edge just names the one it wants. sigma packs an
 * extremity id into 4 bits (16 at most, one taken by "none"), so this range
 * can't grow past 15 steps.
 */
export const EDGE_ARROW_SIZE_MIN = 0.5;
export const EDGE_ARROW_SIZE_MAX = 5;
export const EDGE_ARROW_SIZE_STEP = 0.5;

const ARROW_STEP_COUNT = Math.round((EDGE_ARROW_SIZE_MAX - EDGE_ARROW_SIZE_MIN) / EDGE_ARROW_SIZE_STEP) + 1;
/**
 * Thinnest an edge gets on screen - nearly every edge at the default zoom.
 * sigma's default is 1.7, but since v4 it draws the same number visibly
 * thinner than before; this matches the previous look.
 */
const MIN_EDGE_THICKNESS = 2.7;
/** sigma's own default arrowhead proportions, relative to the edge's thickness - what an arrow size of 1 looks like. Scaled back by what MIN_EDGE_THICKNESS adds, so arrowheads don't grow along with it. */
const ARROW_LENGTH_RATIO = (5 * 1.7) / MIN_EDGE_THICKNESS;
const ARROW_WIDTH_RATIO = (4 * 1.7) / MIN_EDGE_THICKNESS;

/** The name to put in an edge's `head`/`tail` attribute for an arrowhead of this size - the closest registered one, for a saved setting that isn't exactly on a slider step. */
export function arrowExtremityName(arrowSize: number): string {
	const step = Math.round((arrowSize - EDGE_ARROW_SIZE_MIN) / EDGE_ARROW_SIZE_STEP);
	return `arrow${Math.min(ARROW_STEP_COUNT - 1, Math.max(0, step))}`;
}

function createArrowExtremities(): EdgeExtremity[] {
	return Array.from({ length: ARROW_STEP_COUNT }, (_, step) => {
		const size = EDGE_ARROW_SIZE_MIN + step * EDGE_ARROW_SIZE_STEP;
		const arrow = extremityArrow({ lengthRatio: ARROW_LENGTH_RATIO * size, widthRatio: ARROW_WIDTH_RATIO * size });
		const name = arrowExtremityName(size);
		// sigma calls an extremity's GLSL function by its name, and two
		// functions of the same name don't compile - so both get renamed.
		return { ...arrow, name, glsl: arrow.glsl.replace('extremity_arrow(', `extremity_${name}(`) };
	});
}

/** Builds a graphology graph from generated data, with random initial positions (required before running FA2) and node styling. */
export function buildGraph(data: GeneratedGraph, imageUrlForNode: (nodeId: string) => string | undefined): Graph {
	const graph = new Graph();

	for (const node of data.nodes) {
		const image = node.hasImage ? imageUrlForNode(node.id) : undefined;
		graph.addNode(node.id, {
			label: node.label,
			x: Math.random(),
			y: Math.random(),
			size: image ? 6 : 3,
			color: image ? IMAGE_NODE_COLOR : GRAPH_COLOR,
			type: image ? 'image' : undefined,
			image,
		});
	}
	for (const edge of data.edges) {
		if (!graph.hasEdge(edge.source, edge.target)) {
			graph.addEdge(edge.source, edge.target);
		}
	}

	return graph;
}

export interface CreateRendererOptions {
	defaultEdgeColor?: string;
	labelColor?: string;
	/** Background fill for a hovered node's label box - sigma's own default is a hardcoded white, unreadable behind a dark theme's light label text. */
	hoverBackgroundColor?: string;
	/** on-screen node size a label must cross before it renders - user-tunable (Appearance panel), see settings.ts's ClewAppearanceSettings.labelSizeThreshold. */
	labelRenderedSizeThreshold?: number;
	/** how many labels are allowed to render per area at a given zoom - user-tunable, see settings.ts's ClewAppearanceSettings.labelDensity. */
	labelDensity?: number;
}

/** Node label font size at the camera's resting ratio (1), and the ceiling labels are kept to, so zooming in never grows them. */
const LABEL_SIZE_BASE = 14;
/** Smallest size labels shrink to while zoomed out - small enough to noticeably reduce overlap, still legible. */
const LABEL_SIZE_MIN = 6;

/**
 * GitHub backlog item 13, "Dynamische Schriftgröße bei Zoom": at a constant
 * label size, zooming out to see the whole graph packs many more full-size
 * labels into the same screen area, so they overlap into unreadable mush -
 * user-reported. sigma divides the label size by whatever this returns for
 * the camera's current `ratio` (1 at rest, growing as you zoom out), so
 * labels shrink with the zoom between the two bounds above. labelDensity
 * still separately governs *how many* labels may render at all.
 */
function zoomToLabelSizeRatio(ratio: number): number {
	return Math.min(LABEL_SIZE_BASE / LABEL_SIZE_MIN, Math.max(1, ratio));
}

/** sigma's own pre-v4 default thickness of an edge without a `size` - its current default is twice that. */
const DEFAULT_EDGE_SIZE = 0.5;

/**
 * Overrides how a node/edge is drawn without touching the graph: receives
 * its attributes, returns them with whatever should differ. On top of the
 * attributes vaultGraph.ts/paintVisualEncoding() set, two are understood:
 * `hidden` (don't draw it at all) and `forceLabel` (show its label regardless
 * of labelSizeThreshold/labelDensity).
 */
export type GraphReducer = (key: string, attr: Attributes) => Attributes;

interface RendererColors {
	edge: string;
	label: string;
	hoverBackground: string;
}

/** Everything about the drawing GraphPane changes while a renderer is alive. A plain object rather than fields on GraphRenderer, since sigma's constructor already draws once - and so reads this - before a subclass's own fields exist. */
interface LiveDrawingState {
	nodeReducer: GraphReducer | null;
	edgeReducer: GraphReducer | null;
	colors: RendererColors;
}

/** Translates GraphReducer's `hidden`/`forceLabel` into sigma's own style properties. */
function toDisplayData(attr: Attributes): Attributes {
	const { hidden, forceLabel, ...rest } = attr;
	if (hidden) rest.visibility = 'hidden';
	if (forceLabel) rest.labelVisibility = 'visible';
	return rest;
}

/**
 * sigma takes its reducers once, at construction, but GraphPane swaps them
 * constantly (hover, Filter, Focus, Find-path, Timeline, Diagnostics each
 * install their own, "whoever set them last wins"). So sigma gets one fixed
 * reducer that delegates to whichever is current.
 */
export class GraphRenderer extends Sigma {
	constructor(
		graph: Graph,
		container: HTMLElement,
		options: ConstructorParameters<typeof Sigma>[2],
		private readonly live: LiveDrawingState,
	) {
		super(graph, container, options);
	}

	getNodeReducer(): GraphReducer | null {
		return this.live.nodeReducer;
	}

	getEdgeReducer(): GraphReducer | null {
		return this.live.edgeReducer;
	}

	/** Replaces both reducers (null: draw everything from its plain attributes) and repaints on the next frame. */
	setReducers(nodeReducer: GraphReducer | null, edgeReducer: GraphReducer | null): void {
		this.live.nodeReducer = nodeReducer;
		this.live.edgeReducer = edgeReducer;
		this.scheduleRefresh();
	}

	/** Replaces the given theme-derived colors and repaints on the next frame. */
	setColors(colors: Partial<RendererColors>): void {
		Object.assign(this.live.colors, colors);
		this.scheduleRefresh();
	}
}

/** A texture unit neither sigma (0 to 7) nor @sigma/node-image (6 to 29) ever reads from - WebGL 2 guarantees at least 32. */
const UNUSED_TEXTURE_UNIT = 31;

/**
 * Works around a sigma bug (4.1.4) that broke clicking and dragging nodes as
 * soon as the camera had moved. On every frame, sigma re-creates the texture
 * it draws clickable node ids into, binding it to whichever texture unit
 * happens to be active - usually 0. While drawing those ids it also skips
 * layerImage()'s own setup, leaving that layer's image sampler on its default
 * unit: 0 as well. Reading the very texture being drawn to is an error
 * ("Feedback loop formed between Framebuffer and active Texture"), so WebGL
 * drops the draw and no node can be hit anymore. Only frames that also
 * re-upload the graph's data happen to rebind unit 0 in between and get away
 * with it. 'afterClear' fires right before that texture is re-created.
 */
function keepPickingTextureApart(renderer: Sigma): void {
	const gl = renderer.getWebGLContext();
	renderer.on('afterClear', () => gl.activeTexture(gl.TEXTURE0 + UNUSED_TEXTURE_UNIT));
}

/** How long the mouse captor must stay quiet before watchMoveForEdgeVisibility() treats the interaction as settled - see that function's own docstring. Comfortably longer than sigma's own drag-release refresh delay (0ms), its default drag-inertia coast (200ms), and its default wheel-zoom tween (250ms), so it always fires strictly after whichever one is actually running finishes, not mid-tween. */
const MOVE_SETTLE_MS = 400;

/**
 * Backstops sigma's own `hideEdgesOnMove` cleanup for the cases it doesn't
 * cover - user report: "Nach dem Verschieben des Graphen werden oft nur die
 * Punkte ohne Kanten dargestellt." (edges stay hidden after panning). Sigma
 * hides edges while `camera.isAnimating() || mouseCaptor.isMoving ||
 * mouseCaptor.draggedEvents || mouseCaptor.currentWheelDirection` is true,
 * and only patches one specific path back to visible: MouseCaptor's own
 * `mouseup` handler schedules exactly one `renderer.refresh()` a single
 * `setTimeout(…, 0)` tick after release (sigma's own source comment cites
 * https://github.com/jacomyal/sigma.js/issues/1290). That one refresh fires
 * too early to help here: releasing the mouse while still moving kicks off
 * a drag-inertia `camera.animate()` coast (200ms by default), so
 * `camera.isAnimating()` is still true at that 0ms mark - the "fix" refresh
 * just repaints one more still-hidden-edges frame, and nothing schedules
 * another once the coast actually stops. Wheel-zoom (including a trackpad's
 * two-finger pan/pinch, which the browser also reports as `wheel` events)
 * has no equivalent post-move refresh at all.
 *
 * Deliberately keyed off the mouse captor's own gesture events (`mouseup`/
 * `mouseleave`/`wheel`), not the camera's `updated` event - an earlier
 * version listened to `updated` instead, on the reasoning that every camera
 * state change (drag, inertia, wheel tween, *and* a programmatic
 * `camera.reset()`) fires it regardless of cause. That reasoning was
 * correct but too broad in practice: `updated` also fires for every
 * *programmatic* camera change, including GraphPane's own
 * `resetCameraAndRefresh()` - which setForceLayout() already calls on a
 * repeating 150ms interval for several seconds while ForceAtlas2 settles,
 * specifically to keep the camera tracking the growing layout live (see
 * its own docstring). Debouncing a `refresh()` off the same `updated`
 * stream that mechanism was busy driving at high frequency caused a real
 * crash switching Radial → Force ("Uncaught RangeError: Maximum call stack
 * size exceeded") - user-reported. Scoped to the mouse captor's own
 * gesture events instead: these only fire for genuine user interaction
 * (an actual mouse drag/release or wheel tick), never for a layout switch's
 * own camera resets, so this can no longer interact with
 * `resetCameraAndRefresh()`'s already-established refresh cadence at all.
 */
function watchMoveForEdgeVisibility(renderer: Sigma): void {
	const mouseCaptor = renderer.getMouseCaptor();
	let timeout: number | null = null;
	const scheduleRefresh = (): void => {
		if (timeout !== null) window.clearTimeout(timeout);
		timeout = window.setTimeout(() => {
			timeout = null;
			renderer.refresh();
		}, MOVE_SETTLE_MS);
	};
	mouseCaptor.on('mouseup', scheduleRefresh);
	mouseCaptor.on('mouseleave', scheduleRefresh);
	mouseCaptor.on('wheel', scheduleRefresh);
}

export function createRenderer(graph: Graph, container: HTMLElement, options: CreateRendererOptions = {}): GraphRenderer {
	const {
		defaultEdgeColor = '#888888',
		labelColor = '#dcddde',
		hoverBackgroundColor = '#ffffff',
		labelRenderedSizeThreshold = 9,
		labelDensity = 0.5,
	} = options;

	const live: LiveDrawingState = {
		nodeReducer: null,
		edgeReducer: null,
		// At vault scale (tens of thousands of edges) even a fairly
		// transparent edge color saturates into a solid mass once enough
		// lines overlap - low alpha here matters more than it looks like it
		// should in isolation. Caller (GraphPane) passes theme-derived
		// colors (see theme.ts); the defaults only matter for the spike
		// harness, which has no Obsidian theme to read.
		colors: { edge: defaultEdgeColor, label: labelColor, hoverBackground: hoverBackgroundColor },
	};

	const renderer = new GraphRenderer(
		graph,
		container,
		{
			primitives: {
				nodes: {
					layers: createNodeLayers(),
					label: { margin: 3, font: { family: 'Arial' }, zoomToLabelSizeRatioFunction: zoomToLabelSizeRatio },
				},
				edges: { extremities: createArrowExtremities() },
			},
			styles: {
				nodes: [
					DEFAULT_STYLES.nodes,
					{
						labelSize: LABEL_SIZE_BASE,
						// Only the default: the dim reducers (hover, path-find)
						// set a `labelColor` of their own alongside a dimmed node
						// `color`, so the label fades in step with the dot
						// instead of staying full-brightness while everything
						// around it dims.
						labelColor: () => live.colors.label,
						backdropColor: () => live.colors.hoverBackground,
						backdropShadowColor: 'rgba(0, 0, 0, 0.35)',
						backdropShadowBlur: 8,
						backdropPadding: 3,
						backdropCornerRadius: 4,
					},
				],
				edges: [
					DEFAULT_STYLES.edges,
					{
						size: { attribute: 'size', defaultValue: DEFAULT_EDGE_SIZE },
						color: (attr: Attributes) => (attr.color as string | undefined) ?? live.colors.edge,
						// Set by GraphPane's applyEdgeStyle() while
						// showEdgeDirection is on.
						head: { attribute: 'head', defaultValue: 'none' },
						tail: { attribute: 'tail', defaultValue: 'none' },
					},
				],
			},
			nodeReducer: (node, _data, attr) =>
				live.nodeReducer ? toDisplayData(live.nodeReducer(node, attr)) : attr,
			edgeReducer: (edge, _data, attr) =>
				live.edgeReducer ? toDisplayData(live.edgeReducer(edge, attr)) : attr,
			settings: {
				// Node/edge sizes are pixels at the default zoom (see
				// vaultGraph.ts's sizeNodesByDegree()), not distances in the
				// layout's own coordinates as sigma assumes by default - those
				// differ wildly between layouts.
				itemSizesReference: 'screen',
				minEdgeThickness: MIN_EDGE_THICKNESS,
				renderEdgeLabels: false,
				// A vault-change refresh (StandaloneGraphView's create/changed/
				// resolved listeners -> GraphPane.setFiles()) tears down and
				// recreates the Sigma instance on the graph's *current*
				// container element, whatever its size happens to be right now
				// - and Obsidian gives a background (not currently active) tab's
				// view a 0x0 container, since it's display:none. Without this,
				// Sigma throws synchronously the moment that happens ("Container
				// has no width"), and since nothing in setFiles() catches it,
				// the rebuild aborts right there: no renderer ever gets
				// assigned, so the view is just left empty - reported as "the
				// graph is empty after a new node/edge is added" (only visible
				// once you switch back to the tab, at which point nothing
				// triggered a refresh to fix it). GraphPane.handleResize()
				// (wired to Obsidian's onResize() lifecycle hook) is the other
				// half of this fix - it makes the renderer catch up once the
				// container's real size comes back.
				allowInvalidContainer: true,
				hideEdgesOnMove: true,
				// Level-of-detail: without this, sigma renders a label for
				// nearly every node regardless of zoom, which is unreadable at
				// vault scale (thousands of overlapping labels). Raising the
				// threshold means a node's on-screen size has to cross it before
				// its label shows, so only hub nodes (sized bigger via
				// sizeNodesByDegree in vaultGraph.ts) label at low zoom -
				// zooming in grows every node's screen size and progressively
				// reveals the rest. Has to stay finite: an Infinity threshold
				// (tried once, for forceLabel-only labels) broke rendering
				// altogether as soon as a node was hovered.
				labelRenderedSizeThreshold,
				labelDensity,
				hideLabelsOnMove: true,
			},
		},
		live,
	);

	keepPickingTextureApart(renderer);
	watchMoveForEdgeVisibility(renderer);
	return renderer;
}
