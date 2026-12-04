import Product from '../models/Product.js'

const give = (ownerId, rows) => Promise.all(rows.map(([id, qty]) =>
  Product.updateOne({ _id: id, ownerId }, { $inc: { stock: qty } })))

// Takes stock for a bill, all or nothing. Returns a function that puts it back.
export const reserveStock = async (ownerId, items) => {
  const need = new Map()
  for (const i of items) need.set(String(i.productId), (need.get(String(i.productId)) || 0) + i.quantity)
  const taken = []
  try {
    for (const [id, qty] of need) {
      const r = await Product.updateOne({ _id: id, ownerId, stock: { $gte: qty } }, { $inc: { stock: -qty } })
      if (!r.modifiedCount) { await give(ownerId, taken); return null }
      taken.push([id, qty])
    }
  } catch (err) {
    await give(ownerId, taken)
    throw err
  }
  return () => give(ownerId, taken)
}
