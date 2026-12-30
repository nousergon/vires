import { describe, it, expect, vi, beforeEach } from 'vitest'
import { onlineManager } from '@tanstack/react-query'
import { screen, fireEvent } from '@testing-library/react'
import { renderWithProviders, makeExercise } from '../test/utils'
import ExercisesPage from './ExercisesPage'
import { api } from '../lib/api'

beforeEach(() => vi.restoreAllMocks())

describe('ExercisesPage', () => {
  it('shows the prompt before any query', async () => {
    vi.spyOn(api, 'listExercises').mockResolvedValue([])
    renderWithProviders(<ExercisesPage />)
    expect(await screen.findByText('Search the exercise library')).toBeInTheDocument()
  })

  it('searches and renders results with provenance + aliases', async () => {
    vi.spyOn(api, 'listExercises').mockResolvedValue([
      makeExercise({ id: 3, name: 'RDL', provenance: 'user', aliases: ['Romanian Deadlift'], mechanic: 'compound' }),
    ])
    renderWithProviders(<ExercisesPage />)
    fireEvent.change(screen.getByPlaceholderText(/Search/), { target: { value: 'rdl' } })
    expect(await screen.findByText('RDL')).toBeInTheDocument()
    expect(screen.getByText('user')).toBeInTheDocument() // non-canonical provenance badge
    expect(screen.getByText(/aka Romanian Deadlift/)).toBeInTheDocument()
  })

  it('searches a cached response offline without requesting each letter', async () => {
    const list = vi.spyOn(api, 'listExercises').mockResolvedValue([makeExercise({ name: 'Clean' })])
    onlineManager.setOnline(false)
    try {
      renderWithProviders(<ExercisesPage />)
      const input = screen.getByPlaceholderText(/Search/)
      fireEvent.change(input, { target: { value: 'cl' } })
      expect(await screen.findByText('Clean')).toBeInTheDocument()
      fireEvent.change(input, { target: { value: 'zzzzz' } })
      expect(screen.getByText('No matches')).toBeInTheDocument()
      expect(list).toHaveBeenCalledTimes(1)
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it('does not report an unavailable library as no matches', async () => {
    vi.spyOn(api, 'listExercises').mockRejectedValue(new TypeError())
    renderWithProviders(<ExercisesPage />)
    fireEvent.change(screen.getByPlaceholderText(/Search/), { target: { value: 'clean' } })
    expect(await screen.findByText('Could not load exercises')).toBeInTheDocument()
    expect(screen.queryByText('No matches')).not.toBeInTheDocument()
  })

  it('shows a no-matches state', async () => {
    vi.spyOn(api, 'listExercises').mockResolvedValue([])
    renderWithProviders(<ExercisesPage />)
    fireEvent.change(screen.getByPlaceholderText(/Search/), { target: { value: 'zzzz' } })
    expect(await screen.findByText('No matches')).toBeInTheDocument()
  })

  it('opens the new-exercise picker', async () => {
    vi.spyOn(api, 'listExercises').mockResolvedValue([])
    renderWithProviders(<ExercisesPage />)
    fireEvent.click(screen.getByText('New'))
    expect(await screen.findByText('Add exercise')).toBeInTheDocument()
  })
})
