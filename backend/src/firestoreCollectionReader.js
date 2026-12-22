import { FieldPath } from "firebase-admin/firestore";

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

export async function readFirestoreCollectionPage(db, collectionName, {
  filters = [],
  orderBy = [],
  limit = 20,
  startAfter = [],
} = {}) {
  if (!db || typeof db.collection !== "function") {
    throw new TypeError("A Firestore database instance is required.");
  }
  if (typeof collectionName !== "string" || !/^[A-Za-z][A-Za-z0-9_]*$/.test(collectionName)) {
    throw new TypeError("A valid Firestore collection name is required.");
  }
  if (!Array.isArray(filters) || filters.some((filter) =>
    !Array.isArray(filter) || filter.length !== 3
    || typeof filter[0] !== "string" || typeof filter[1] !== "string"
  )) {
    throw new TypeError("Firestore filters must contain a field, operator and value.");
  }
  if (!Array.isArray(orderBy) || orderBy.length === 0 || orderBy.some((item) =>
    !item || typeof item.field !== "string"
    || !["asc", "desc"].includes(item.direction || "asc")
  )) {
    throw new TypeError("A paginated Firestore read requires valid ordering fields.");
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new TypeError("Firestore page limit must be an integer from 1 to 100.");
  }
  if (!Array.isArray(startAfter) || (startAfter.length !== 0 && startAfter.length !== orderBy.length)) {
    throw new TypeError("Firestore cursor values must match the ordering fields.");
  }

  let query = db.collection(collectionName);
  for (const [field, operator, value] of filters) {
    query = query.where(field, operator, value);
  }
  for (const item of orderBy) {
    query = query.orderBy(item.field === "__name__" ? FieldPath.documentId() : item.field, item.direction || "asc");
  }
  if (startAfter.length) query = query.startAfter(...startAfter);
  const snapshot = await query.limit(limit + 1).get();
  const hasMore = snapshot.docs.length > limit;
  const pageDocs = hasMore ? snapshot.docs.slice(0, limit) : snapshot.docs;
  const documents = pageDocs.map((document) => ({
    id: document.id,
    data: document.data(),
  }));
  const last = pageDocs[pageDocs.length - 1];
  const nextCursor = hasMore && last
    ? orderBy.map((item) => item.field === "__name__"
      ? last.id
      : (typeof last.get === "function" ? last.get(item.field) : last.data()[item.field]))
    : null;

  return { documents, hasMore, nextCursor };
}


export async function readFirestoreDocument(db, documentPath) {
  if (!db || typeof db.doc !== "function") {
    throw new TypeError("A Firestore database instance is required.");
  }
  if (typeof documentPath !== "string"
    || !/^[A-Za-z][A-Za-z0-9_]*\\/[A-Za-z0-9_-]+$/.test(documentPath)) {
    throw new TypeError("A valid Firestore document path is required.");
  }
  const snapshot = await db.doc(documentPath).get();
  return snapshot.exists
    ? { id: snapshot.id, data: snapshot.data() }
    : null;
}
