const inrFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0,
});

const inrPreciseFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/**
 * Formats integer minor currency units (paise) into INR (₹).
 * Example: 150000 -> "₹1,500"
 */
export function formatINR(priceMinor: number): string {
  const rupees = priceMinor / 100;
  if (Number.isInteger(rupees)) {
    return inrFormatter.format(rupees);
  }
  return inrPreciseFormatter.format(rupees);
}

export function formatEventDate(isoDate: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(isoDate));
}

export function formatShowTime(isoDate: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(isoDate));
}
