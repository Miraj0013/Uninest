import { configure } from '@testing-library/react'
import { afterEach } from 'vitest'
import { takeLoopReport } from './fakeServer.js'

// findBy*/waitFor wait up to 3 s (default 1 s): pages render the whole app shell, which is slow when
// every test file runs in parallel on a busy machine.
configure({ asyncUtilTimeout: 3000 })

// Fail a test clearly if it was stopped by the fake server's request budget (see fakeServer.js).
afterEach(() => {
  const report = takeLoopReport()
  if (report) {
    throw new Error(report)
  }
})
