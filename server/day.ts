export function dayOf(timeZone?: string): (date: Date) => string {
  if (timeZone) {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone }).format;
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
    }
  }
  return (date) => date.toISOString().slice(0, 10);
}
