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

  let query = db.collection(collectionName);
  for (const filter of filters) {
    if (!Array.isArray(filter) || filter.length !== 3
      || typeof filter[0] !== "string" || typeof filter[1] !== "string") {
      throw new TypeError("Each Firestore filter must contain a field, operator and value.");
    }
    query = query.where(filter[0], filter[1], filter[2]);
  }

  const snapshot = await query.get();
  return snapshot.docs.map((document) => ({
    id: document.id,
    data: document.data(),
  }));
}
