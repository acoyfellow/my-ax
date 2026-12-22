import { Effect, Schema } from "effect";
import { Html, HtmlServer } from "effect/ui/html";
import { renderCosmWithVocab, type CosmUiVocab } from "./cosm-effect-ui";
import type { CosmTileNode } from "./cosm-tile";

const Empty = Schema.Struct({});

/**
 * Renders any COSM wire string or parsed tree through real `effect/ui/html`
 * (`effect >= 4.2.1`) via `Html.component` + `HtmlServer.renderToHtml`.
 * Zero Kumo, zero Svelte.
 */
export async function renderCosmViaEffectUi(cosmOrNode: string | CosmTileNode, name = "CosmSurface") {
  const comp = Html.component({
    name,
    props: Empty,
    model: Empty,
    message: Schema.Never,
  }).make({
    init: () => ({}),
    update: (m) => m,
    view: (h) => renderCosmWithVocab(cosmOrNode, h as unknown as CosmUiVocab<unknown>) as never,
  });
  return Effect.runPromise(HtmlServer.renderToHtml(comp as never, {}));
}
