import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeExercise } from '../test/utils'
import { search } from './exerciseSearch'

const seedPath = resolve(import.meta.dirname, '../../../api/db/seed_data/exercises.json')
const seed: { name: string }[] = JSON.parse(readFileSync(seedPath, 'utf8'))
const catalog = seed.map(({ name }, id) => makeExercise({ id, name }))

describe('exercise search', () => {
  it.each([
    ['clean', 'Clean'],
    ['farmers walk', "Farmer's Walk"],
    ['pull up', 'Pullups'],
    ['situp', 'Sit-Up'],
    ['RDL', 'Romanian Deadlift'],
    ['romanian dead lift', 'Romanian Deadlift'],
    ['deadlfit', 'Barbell Deadlift'],
    ['GHR', 'Glute Ham Raise'],
    ['bb row', 'Bent Over Barbell Row'],
  ])('ranks the catalog match first for %s', (text, name) => {
    expect(search(catalog, text)[0]?.name).toBe(name)
  })

  it('keeps average search time under 20 ms on the loaded catalog', () => {
    search(catalog, 'd')
    const start = performance.now()
    const runs = 30
    for (let i = 0; i < runs; i++) search(catalog, 'deadlfit')
    expect((performance.now() - start) / runs).toBeLessThan(20)
  })

  it('matches aliases and prefers fewer extra words before ownership breaks ties', () => {
    const own = makeExercise({ name: 'My lift', aliases: ['Décline Press'], provenance: 'user' })
    const short = makeExercise({ name: 'Decline Press' })
    const long = makeExercise({ name: 'Decline Dumbbell Press', provenance: 'user' })
    expect(search([long, short, own], 'pre dec')).toEqual([own, short, long])
  })

  it('expands equipment and leg curl shorthand', () => {
    expect(search(catalog, 'hammy curls')[0]?.name).toMatch(/leg curl/i)
    expect(search(catalog, 'db bench')[0]?.name).toContain('Dumbbell')
    expect(search(catalog, 'kb swing')[0]?.name).toContain('Kettlebell')
  })

  it('caps broad matches and leaves blank or unrelated input empty', () => {
    expect(search(catalog, 'b')).toHaveLength(25)
    expect(search(catalog, '  ')).toEqual([])
    expect(search(catalog, 'zzzzz')).toEqual([])
  })
})
