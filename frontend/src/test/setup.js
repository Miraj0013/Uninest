import { afterEach } from 'vitest'
import { takeLoopReport } from './fakeServer.js'

// Fail a test clearly if it was stopped by the fake server's request budget (see fakeServer.js).
afterEach(() => {
  const report = takeLoopReport()
  if (report) {
    throw new Error(report)
  }
})
