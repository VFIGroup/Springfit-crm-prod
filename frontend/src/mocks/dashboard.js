// Sample data for the dashboard, taken from the design. During API integration each export
// here is replaced by a real API response with the same shape.

export const navCounts = { newLeads: 24, followUpsDue: 12 }

export const BRANDS = [
  { id: 'all', label: 'All brands' },
  { id: 'springfit', label: 'Springfit' },
  { id: 'serta', label: 'Serta' },
  { id: 'simmons', label: 'Simmons Beautyrest' },
  { id: 'amore', label: 'Amore' },
]

export const RANGES = [
  { id: 'today', label: 'Today' },
  { id: '7d', label: '7 days' },
  { id: '30d', label: '30 days' },
]

export const focus = {
  waitingLeads: 24,
  oldestWaiting: '38 minutes',
  telecallersOnline: 6,
  onlineSample: ['Ravi Kumar', 'Sana Mehra', 'Arjun Pillai'],
}

/**
 * KPI cards per date range. `changeTone`: positive | negative | neutral.
 * `trend` is the last 7 periods (oldest first) for the mini bar chart.
 */
export const kpisByRange = {
  today: {
    newLeads: { value: '102', change: '+6%', changeTone: 'positive', caption: 'vs yesterday' },
    contacted: { value: '83', change: '81%', changeTone: 'neutral', caption: 'of new leads' },
    converted: { value: '8', change: '7.8%', changeTone: 'neutral', caption: 'conversion rate' },
    firstResponse: { value: '12 min', change: '−1 min', changeTone: 'positive', caption: 'vs yesterday' },
  },
  '7d': {
    newLeads: { value: '698', change: '+12%', changeTone: 'positive', caption: 'vs last week' },
    contacted: { value: '571', change: '82%', changeTone: 'neutral', caption: 'of new leads' },
    converted: { value: '61', change: '8.7%', changeTone: 'neutral', caption: 'conversion rate' },
    firstResponse: { value: '14 min', change: '+2 min', changeTone: 'negative', caption: 'vs last week' },
  },
  '30d': {
    newLeads: { value: '2,914', change: '+6%', changeTone: 'positive', caption: 'vs previous 30 days' },
    contacted: { value: '2,402', change: '82%', changeTone: 'neutral', caption: 'of new leads' },
    converted: { value: '241', change: '8.3%', changeTone: 'neutral', caption: 'conversion rate' },
    firstResponse: {
      value: '16 min',
      change: '−4 min',
      changeTone: 'positive',
      caption: 'vs previous 30 days',
    },
  },
}

export const kpiTrends = {
  newLeads: [122, 118, 84, 81, 95, 96, 102],
  contacted: [101, 97, 68, 65, 78, 79, 83],
  converted: [12, 11, 6, 7, 9, 8, 8],
  firstResponse: [17, 16, 13, 12, 14, 13, 12],
}

/** Daily leads per source for the stacked bar chart (last 7 days). */
export const leadsBySource = {
  total: 698,
  axisMax: 150,
  days: [
    { day: 'Sat', Meta: 63, Google: 37, Website: 22 },
    { day: 'Sun', Meta: 58, Google: 41, Website: 19 },
    { day: 'Mon', Meta: 42, Google: 28, Website: 14 },
    { day: 'Tue', Meta: 38, Google: 31, Website: 12 },
    { day: 'Wed', Meta: 51, Google: 26, Website: 18 },
    { day: 'Thu', Meta: 47, Google: 34, Website: 15 },
    { day: 'Fri', Meta: 55, Google: 30, Website: 17 },
  ],
  highlights: [
    { label: 'Daily average', value: '100 leads' },
    { label: 'Busiest day', value: 'Sat · 122' },
    { label: 'Weekend share', value: '34%' },
  ],
}

export const sourceSplit = [
  { name: 'Meta', via: 'Facebook and Instagram lead ads', count: 354, percent: 50.7 },
  { name: 'Google', via: 'Google Ads lead forms', count: 227, percent: 32.5 },
  { name: 'Website', via: 'Brand website enquiry forms', count: 117, percent: 16.8 },
]

export const brandSplit = [
  { name: 'Springfit', count: 312, percent: 44.7 },
  { name: 'Serta', count: 214, percent: 30.7 },
  { name: 'Simmons Beautyrest', count: 172, percent: 24.6 },
]

export const funnel = {
  total: 698,
  stages: [
    { name: 'Received', count: 698, percent: 100 },
    { name: 'Contacted', count: 571, percent: 81.8 },
    { name: 'Store visit booked', count: 164, percent: 23.5 },
    { name: 'Negotiation', count: 97, percent: 13.9 },
    { name: 'Converted', count: 61, percent: 8.7 },
  ],
}

export const followUpsToday = {
  due: 12,
  overdue: 2,
  items: [
    { id: 'f1', name: 'Rohit Verma', note: 'Springfit · Queen, orthopedic', time: 'Overdue · 11:30', overdue: true },
    { id: 'f2', name: 'Sneha Kapoor', note: 'Simmons Beautyrest · King, pocket spring', time: '2:00 PM' },
    { id: 'f3', name: 'Imran Ali', note: 'Serta · Wants a store visit', time: '3:15 PM' },
    { id: 'f4', name: 'Kavya Nair', note: 'Springfit · Price callback', time: '4:30 PM' },
    { id: 'f5', name: 'Manish Tiwari', note: 'Serta · Hybrid, EMI question', time: '6:00 PM' },
  ],
}

/** Phone numbers arrive already masked from the server. `owner: null` means unassigned. */
export const recentLeads = [
  {
    id: 'l1',
    name: 'Priya Sharma',
    phone: '+91 98••• ••521',
    source: 'Meta',
    brand: 'Springfit',
    city: 'Noida',
    interest: 'Queen, orthopedic',
    status: 'New',
    owner: null,
    received: '2 min ago',
  },
  {
    id: 'l2',
    name: 'Aman Gupta',
    phone: '+91 99••• ••108',
    source: 'Google',
    brand: 'Simmons Beautyrest',
    city: 'Gurugram',
    interest: 'King, pocket spring',
    status: 'Contacted',
    owner: 'Ravi K.',
    received: '18 min ago',
  },
  {
    id: 'l3',
    name: 'Neha Joshi',
    phone: '+91 87••• ••934',
    source: 'Website',
    brand: 'Serta',
    city: 'Delhi',
    interest: 'Store visit',
    status: 'Visit booked',
    owner: 'Sana M.',
    received: '41 min ago',
  },
  {
    id: 'l4',
    name: 'Vikram Rao',
    phone: '+91 70••• ••266',
    source: 'Meta',
    brand: 'Springfit',
    city: 'Ghaziabad',
    interest: 'Single, coir',
    status: 'Contacted',
    owner: 'Ravi K.',
    received: '1 hr ago',
  },
  {
    id: 'l5',
    name: 'Farah Khan',
    phone: '+91 96••• ••713',
    source: 'Google',
    brand: 'Serta',
    city: 'Faridabad',
    interest: 'Hybrid mattress',
    status: 'Converted',
    owner: 'Arjun P.',
    received: '2 hr ago',
  },
  {
    id: 'l6',
    name: 'Deepak Yadav',
    phone: '+91 81••• ••450',
    source: 'Meta',
    brand: 'Simmons Beautyrest',
    city: 'Noida',
    interest: 'Pillows and protector',
    status: 'Lost',
    owner: 'Sana M.',
    received: '3 hr ago',
  },
]
