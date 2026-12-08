export const maxReplyDrainMs = 30_000

export function replyWindow(spec, input, startedAt) {
  const deadline = startedAt + spec.timeoutMs
  return ({ now, lastSignalAt, tasksActive, taskFinishedAt, playbackPending }) => {
    const receivedReply = lastSignalAt >= Math.max(input.start, taskFinishedAt - 250)
    const audibleTail = lastSignalAt >= input.start && now - lastSignalAt <= spec.quietMs
    const complete = !tasksActive && !playbackPending && receivedReply && !audibleTail
      && now >= input.end + (spec.minAfterMs || 0)
    if (complete) return { observed: true, reason: 'observed', afterDeadlineMs: Math.max(0, now - deadline) }
    if (now < deadline) return false
    // A late task must have an opportunity to hand its result to the
    // speaker. Record the deadline miss and keep a separate capture limit.
    const justFinishedLate = taskFinishedAt >= deadline && now - taskFinishedAt <= spec.quietMs
    const inFlight = playbackPending || audibleTail || tasksActive || justFinishedLate
    if (inFlight && now < deadline + maxReplyDrainMs) return false
    return { observed: false, reason: inFlight ? 'capture_limit' : 'deadline',
      afterDeadlineMs: now - deadline }
  }
}
