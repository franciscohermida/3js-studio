// The selection: a set of ids in the order they were picked, with change listeners. Ids are the
// app's own (3js Studio uses scene node ids, and "max:<index>" for nodes of an opened .max file).
export class Selection<T> {
  #items: T[] = [];
  #listeners = new Set<(items: readonly T[]) => void>();

  get items(): readonly T[] {
    return this.#items;
  }

  has(item: T): boolean {
    return this.#items.includes(item);
  }

  set(items: Iterable<T>): void {
    this.#items = [...new Set(items)];
    this.#emit();
  }

  add(items: Iterable<T>): void {
    this.set([...this.#items, ...items]);
  }

  remove(items: Iterable<T>): void {
    const gone = new Set(items);
    this.set(this.#items.filter((i) => !gone.has(i)));
  }

  clear(): void {
    if (this.#items.length) this.set([]);
  }

  onChange(listener: (items: readonly T[]) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #emit() {
    for (const listener of this.#listeners) listener(this.#items);
  }
}
