import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ProjectStatusBadge } from '@/components/projects/project-status-badge'
import { projectEstimateState } from '@/lib/projects/estimate-state'

describe('ProjectStatusBadge with an estimate', () => {
  it('shows the estimate states for a sent project', () => {
    const { rerender } = render(<ProjectStatusBadge status="sent" estimate={{ state: 'unopened' }} />)
    expect(screen.getByText('Not opened yet')).toBeTruthy()
    rerender(<ProjectStatusBadge status="sent" estimate={{ state: 'viewed', views: 3 }} />)
    expect(screen.getByText('Viewed 3×')).toBeTruthy()
    rerender(<ProjectStatusBadge status="completed" estimate={{ state: 'accepted' }} />)
    expect(screen.getByText('Accepted')).toBeTruthy()
    rerender(<ProjectStatusBadge status="declined" estimate={{ state: 'declined' }} />)
    expect(screen.getByText('Declined')).toBeTruthy()
  })

  it('keeps the credits pause over the estimate state', () => {
    render(<ProjectStatusBadge status="awaiting_credits" estimate={{ state: 'unopened' }} />)
    expect(screen.getByText('Paused: out of credits')).toBeTruthy()
  })

  it('falls back to the project status when there is no estimate', () => {
    render(<ProjectStatusBadge status="recording" />)
    expect(screen.getByText('In progress')).toBeTruthy()
  })
})

describe('projectEstimateState', () => {
  it('is null while the project is paused for credits', () => {
    expect(projectEstimateState({ status: 'awaiting_credits', estimate_status: { state: 'viewed' } })).toBeNull()
  })
})
