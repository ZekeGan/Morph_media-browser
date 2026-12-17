// A reporter of node:test that tells the runner which test starts and which has ended (R-650).
export default async function* report(events) {
  for await (const { type, data } of events) {
    if (!process.send) continue
    if (type === 'test:dequeue') process.send({ starts: data.name, line: data.line })
    else if (type === 'test:pass' || type === 'test:fail') process.send({ ends: data.name })
  }
  yield ''
}
