type CollectionModel = {
  createCollection(): Promise<unknown>;
  createIndexes(): Promise<unknown>;
};

export function createCollectionInitializer() {
  let initialization: Promise<void> | undefined;
  return (model: CollectionModel) => {
    // Retry a transient failure and share the next attempt across requests.
    initialization ??= (async () => {
      await model.createCollection();
      await model.createIndexes();
    })().catch((error: unknown) => {
      initialization = undefined;
      throw error;
    });
    return initialization;
  };
}
