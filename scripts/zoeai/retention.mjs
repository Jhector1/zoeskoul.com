// Validate a complete operator-exported inventory. No image or tag mutation.
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const registry=JSON.parse(readFileSync(process.argv[2],'utf8'))
const services=['gateway','generation','interactive','media','research']
assert.deepEqual(Object.keys(registry).sort(),services)
for(const name of services){
  const {current,rollback,retained}=registry[name]
  assert.match(current,/^sha256:[0-9a-f]{64}$/)
  assert.match(rollback,/^sha256:[0-9a-f]{64}$/)
  assert.notEqual(current,rollback)
  assert.deepEqual([...retained].sort(),[current,rollback].sort())
}
console.log('TWO_RELEASE_INVENTORY_PASS')
