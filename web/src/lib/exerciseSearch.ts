import { useQuery } from '@tanstack/react-query'
import { api, type Exercise } from './api'

const hour = 60 * 60 * 1000
export const exercisesKey = ['exercises'] as const

export function useExercises(enabled = true) {
  return useQuery({
    queryKey: exercisesKey,
    queryFn: api.listExercises,
    enabled,
    staleTime: hour,
    gcTime: hour,
    retry: false,
    networkMode: 'offlineFirst', // Let the service worker answer even on an offline reload.
  })
}

function normalize(text: string) {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\p{M}'’]/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/(?<=[^s ])s\b/g, '')
    .replace(/\brdl\b/g, 'romanian deadlift')
    .replace(/\bghr\b/g, 'glute ham raise')
    .replace(/\bhammy curl\b/g, 'leg curl')
    .replace(/\bdb\b/g, 'dumbbell')
    .replace(/\bbb\b/g, 'barbell')
    .replace(/\bkb\b/g, 'kettlebell')
}

function trigrams(text: string) {
  const groups = new Set<string>()
  for (let i = 0; i + 2 < text.length; i++) groups.add(text.slice(i, i + 3))
  return groups
}

function parse(text: string) {
  const normalized = normalize(text)
  const compact = normalized.replaceAll(' ', '')
  return { words: normalized.split(' '), compact, groups: trigrams(compact) }
}

type Name = ReturnType<typeof parse>
// React Query replaces the list on a change. Index each snapshot only once.
const indexes = new WeakMap<Exercise[], { exercise: Exercise; names: Name[] }[]>()

function index(exercises: Exercise[]) {
  const cached = indexes.get(exercises)
  if (cached) return cached
  const entries = exercises.map((exercise) => {
    const variants = [exercise.name, ...exercise.aliases]
    if (exercise.name === 'Barbell Deadlift') variants.push('deadlift')
    if (exercise.name === 'Bent Over Barbell Row') variants.push('barbell row')
    return { exercise, names: variants.map(parse) }
  })
  indexes.set(exercises, entries)
  return entries
}

function matchesPrefixes(words: string[], parts: string[]) {
  nextPart: for (const part of parts) {
    for (const word of words) {
      if (word.startsWith(part)) continue nextPart
    }
    return false
  }
  return true
}

function rank(name: Name, query: Name) {
  if (name.compact === query.compact) return 3
  if (matchesPrefixes(name.words, query.words)) return 1 + 1 / name.words.length

  // Dice overlap stays below the prefix tier. A single common triple is too noisy.
  if (query.groups.size < 2) return 0
  let shared = 0
  for (const group of query.groups) if (name.groups.has(group)) shared++
  const similarity = (2 * shared) / (query.groups.size + name.groups.size)
  return shared >= 2 && similarity >= 0.35 ? similarity : 0
}

export function search(exercises: Exercise[], text: string): Exercise[] {
  const query = parse(text)
  if (!query.compact) return []
  const hits = []
  for (const { exercise, names } of index(exercises)) {
    let score = 0
    for (const name of names) score = Math.max(score, rank(name, query))
    if (score) hits.push({ exercise, score })
  }
  return hits
    .sort((a, b) =>
      b.score - a.score ||
      Number(b.exercise.provenance === 'user') - Number(a.exercise.provenance === 'user'),
    )
    .slice(0, 25)
    .map((hit) => hit.exercise)
}
