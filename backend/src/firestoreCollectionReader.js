export async function readFirestoreCollection(db, collectionName, filters = []) {
  if (!db || typeof db.collection !== "function") {
    throw new TypeError("A Firestore database instance is required.");
  }
  if (typeof collectionName !== "string" || !/^[A-Za-z][A-Za-z0-9_]*$/.test(collectionName)) {
    throw new TypeError("A valid Firestore collection name is required.");
  }
  if (!Array.isArray(filters)) {
    throw new TypeError("Firestore filters must be an array.");
  }

  for (const filter of filters) {
    if (!Array.isArray(filter) || filter.length !== 3
      || typeof filter[0] !== "string" || typeof filter[1] !== "string") {
      throw new TypeError("Each Firestore filter must contain a field, operator and value.");
    }
  }

  let query = db.collection(collectionName);
  for (const [field, operator, value] of filters) {
    query = query.where(field, operator, value);
  }

  const snapshot = await query.get();
  return snapshot.docs.map((document) => ({
    id: document.id,
    data: document.data(),
  }));
}
