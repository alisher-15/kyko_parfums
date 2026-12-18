import { homeBlocks, type HomeAnswer, type HomeBlock } from "./home-model";
import { useApi } from "./queries";

export { DEFAULT_ORDER, type HomeBlock, type HomeBlockKey } from "./home-model";

/**
 * The home screen's blocks for this viewer (GET /api/home: the owner's order, what is hidden,
 * the dates and the audience, worked out by the shop), as on the website (lib/home-blocks.ts).
 * Every block in the default order with its own wording until the answer comes, and when it
 * fails (no connection, a shop without the constructor yet), so the screen never waits on it.
 */
export function useHomeBlocks(): HomeBlock[] {
  const home = useApi<HomeAnswer>("/home");
  return homeBlocks(home.data);
}
