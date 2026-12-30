import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, fireEvent, waitFor } from '@testing-library/react'
import { renderWithProviders, makeExercise } from '../test/utils'
import ExercisePicker from './ExercisePicker'
import { api } from '../lib/api'

beforeEach(() => vi.restoreAllMocks())

describe('ExercisePicker', () => {
  it('searches and selects an existing exercise', async () => {
    vi.spyOn(api, 'listExercises').mockResolvedValue([makeExercise({ id: 3, name: 'Romanian Deadlift' })])
    const onSelect = vi.fn()
    const onClose = vi.fn()
    renderWithProviders(<ExercisePicker open onClose={onClose} onSelect={onSelect} />)
    fireEvent.change(screen.getByPlaceholderText(/Search/), { target: { value: 'rdl' } })
    fireEvent.click(await screen.findByText('Romanian Deadlift'))
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('creates a brand-new exercise when nothing matches', async () => {
    const list = vi.spyOn(api, 'listExercises').mockResolvedValue([])
    const create = vi.spyOn(api, 'createExercise').mockResolvedValue({
      created: true,
      reason: 'created',
      exercise: makeExercise({ id: 9, name: 'Jefferson Curl' }),
      duplicate_of: null,
      similar_to: null,
      similar_to_similarity: null,
    })
    const onSelect = vi.fn()
    renderWithProviders(<ExercisePicker open onClose={() => {}} onSelect={onSelect} />)
    fireEvent.change(screen.getByPlaceholderText(/Search/), { target: { value: 'Jefferson Curl' } })
    expect(await screen.findByText('No matches')).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: /Add .* as a new exercise/i }))
    await waitFor(() => expect(create).toHaveBeenCalledWith({ name: 'Jefferson Curl', force: false }))
    await waitFor(() => expect(onSelect).toHaveBeenCalled())
    expect(list).toHaveBeenCalledTimes(2)
  })

  it('reports a failed addition without logging the name or server detail', async () => {
    vi.spyOn(api, 'listExercises').mockResolvedValue([])
    vi.spyOn(api, 'createExercise').mockRejectedValue(new Error('Private detail'))
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {})
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    renderWithProviders(<ExercisePicker open onClose={() => {}} onSelect={vi.fn()} />)
    fireEvent.change(screen.getByPlaceholderText(/Search/), { target: { value: 'Private name' } })
    fireEvent.click(await screen.findByRole('button', { name: /Add .* as a new exercise/i }))
    await waitFor(() => expect(alert).toHaveBeenCalled())
    expect(String(alert.mock.calls)).not.toContain('Private')
    expect(String(log.mock.calls)).not.toContain('Private')
  })

  it('surfaces an exact duplicate and lets you use it (hard block)', async () => {
    vi.spyOn(api, 'listExercises').mockResolvedValue([])
    const dup = makeExercise({ id: 1, name: 'Bench Press' })
    vi.spyOn(api, 'createExercise').mockResolvedValue({
      created: false,
      reason: 'exact',
      exercise: null,
      duplicate_of: dup,
      similar_to: null,
      similar_to_similarity: null,
    })
    const onSelect = vi.fn()
    renderWithProviders(<ExercisePicker open onClose={() => {}} onSelect={onSelect} />)
    fireEvent.change(screen.getByPlaceholderText(/Search/), { target: { value: 'bench' } })
    fireEvent.click(await screen.findByRole('button', { name: /Add .* as a new exercise/i }))
    expect(await screen.findByText('Already in your library:')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Use it'))
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 1, name: 'Bench Press' }))
  })

  it('creates the exercise AND surfaces a non-blocking similar-exercise hint', async () => {
    vi.spyOn(api, 'listExercises').mockResolvedValue([])
    const created = makeExercise({ id: 9, name: 'Lunge Dumbbell Overhead' })
    const similarTo = makeExercise({ id: 2, name: 'Overhead Lunge' })
    vi.spyOn(api, 'createExercise').mockResolvedValue({
      created: true,
      reason: 'created',
      exercise: created,
      duplicate_of: null,
      similar_to: similarTo,
      similar_to_similarity: 0.93,
    })
    const onSelect = vi.fn()
    const onClose = vi.fn()
    renderWithProviders(<ExercisePicker open onClose={onClose} onSelect={onSelect} />)
    fireEvent.change(screen.getByPlaceholderText(/Search/), {
      target: { value: 'Lunge Dumbbell Overhead' },
    })
    fireEvent.click(await screen.findByRole('button', { name: /Add .* as a new exercise/i }))
    // The exercise was already created — the hint never blocked it.
    expect(await screen.findByText(/Similar existing exercise:/)).toBeInTheDocument()
    expect(onSelect).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Use new one'))
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 9 }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
