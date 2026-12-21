// The floating windows' order, front to back, as Max's modeless windows have it: the one opened or clicked last is in
// front. Every window used to stand at the same height, so the page's order decided, and a window opened later could
// open behind one opened earlier (Connect an Agent behind Bake). Each takes a height from 49 down to 40, above the views'
// overlays (up to 30) and below menus, popovers and the quad menu (50); past ten windows the backmost share 40.
import { computed, onScopeDispose, ref, watch } from "vue";

const order = ref<symbol[]>([]);

const drop = (id: symbol) => (order.value = order.value.filter((o) => o !== id));

/**
 * A floating window's place in the order while `open` says it is shown: `z` for its style, `raise` for a pointer down or
 * focus inside it. It comes to the front as it opens.
 */
export function useWindowOrder(open: () => boolean) {
  const id = Symbol();
  const raise = () => {
    if (order.value[0] === id) return;
    order.value = [id, ...order.value.filter((o) => o !== id)];
  };
  watch(open, (shown) => (shown ? raise() : drop(id)), { immediate: true });
  onScopeDispose(() => drop(id));
  const z = computed(() => {
    const depth = order.value.indexOf(id);
    return 49 - Math.min(depth < 0 ? 9 : depth, 9);
  });
  return { z, raise };
}
