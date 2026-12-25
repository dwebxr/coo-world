// One row of `blueprints` or `entities` written to the database: `record` ({ id, data }) in the place of what the row
// held, or null for a row that goes; `replaces`: the id of another row that goes with it (ServerNetwork.rekeyApp).
// `now` is its time (ISO). For the save (network/persistence.js) and for what an end left unsaved (unsavedChanges.js).
export async function saveRow(db, table, id, { record, replaces }, now) {
  const upsert = db =>
    db(table)
      .insert({ ...record, createdAt: now, updatedAt: now })
      .onConflict('id')
      .merge({ ...record, updatedAt: now })
  if (record === null) {
    await db(table).where('id', id).delete()
    if (replaces !== undefined) await db(table).where('id', replaces).delete()
  } else if (replaces !== undefined && typeof db.transaction === 'function') {
    await db.transaction(async trx => {
      await upsert(trx)
      await trx(table).where('id', replaces).delete()
    })
  } else {
    await upsert(db)
    if (replaces !== undefined) await db(table).where('id', replaces).delete()
  }
}
