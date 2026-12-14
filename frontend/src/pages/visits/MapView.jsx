import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { useEffect, useRef } from 'react'
import { cn } from '../../lib/cn'
import '../../styles/map.css'

/**
 * Map for the visit screens (Leaflet + OpenStreetMap tiles, no API key). Pins, lines and circles
 * are plain data; the map redraws when they change and re-fits its view when `fitKey` changes.
 *
 *   <MapView
 *     markers={[{ id, lat, lng, kind: 'stop', label: '3', tone: 'completed', title: 'Sharma Furniture', onClick }]}
 *     lines={[{ id, points: [[lat, lng], …], tone: 'trail' }]}
 *     circles={[{ id, lat, lng, radius: 200, tone: 'accent' }]}
 *     fitKey={day}
 *   />
 *
 * Marker kinds: stop (numbered pin), shop (small pin), person (initials), me (pulsing dot),
 * point (small dot). Tones are CSS classes in styles/map.css, so pins follow the colour theme.
 */
const INDIA = [22.5, 79]

function markerIcon(marker) {
  const tone = marker.tone ? ` vmap--${marker.tone}` : ''
  const selected = marker.selected ? ' vmap--selected' : ''
  const text = String(marker.label ?? '').replace(/[<>&"]/g, '')
  switch (marker.kind) {
    case 'me':
      return L.divIcon({ className: 'vmap-me-wrap', html: '<span class="vmap-me"></span>', iconSize: [22, 22], iconAnchor: [11, 11] })
    case 'person':
      return L.divIcon({
        className: 'vmap-person-wrap',
        html: `<span class="vmap-person${tone}${selected}">${text}</span>`,
        iconSize: [38, 38],
        iconAnchor: [19, 19],
      })
    case 'point':
      return L.divIcon({ className: '', html: `<span class="vmap-point${tone}"></span>`, iconSize: [12, 12], iconAnchor: [6, 6] })
    case 'shop':
      return L.divIcon({
        className: 'vmap-pin-wrap',
        html: `<span class="vmap-pin vmap-pin--small${tone}${selected}"></span>`,
        iconSize: [22, 28],
        iconAnchor: [11, 27],
      })
    default:
      return L.divIcon({
        className: 'vmap-pin-wrap',
        html: `<span class="vmap-pin${tone}${selected}"><b>${text}</b></span>`,
        iconSize: [32, 40],
        iconAnchor: [16, 39],
      })
  }
}

function fitTo(map, bounds, maxZoom) {
  if (bounds.length === 1) map.setView(bounds[0], Math.min(maxZoom, 16))
  else if (bounds.length > 1) map.fitBounds(bounds, { padding: [36, 36], maxZoom })
}

export function MapView({
  markers = [],
  lines = [],
  circles = [],
  fitKey,
  onMapClick,
  className,
  zoomControl = true,
  maxFitZoom = 16,
  ariaLabel = 'Map',
}) {
  const containerRef = useRef(null)
  const mapRef = useRef(null)
  const layerRef = useRef(null)
  const clickRef = useRef(onMapClick)
  const fittedKey = useRef(Symbol('never fitted'))
  // A fit waiting for the map to have a size (e.g. a map in a dialog that isn't shown yet).
  const pendingFit = useRef(null)

  useEffect(() => {
    clickRef.current = onMapClick
  }, [onMapClick])

  // Create the map once.
  useEffect(() => {
    const map = L.map(containerRef.current, {
      center: INDIA,
      zoom: 5,
      zoomControl,
      attributionControl: true,
      scrollWheelZoom: true,
    })
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>',
    }).addTo(map)
    map.attributionControl.setPrefix(false)
    map.on('click', (event) => clickRef.current?.({ lat: event.latlng.lat, lng: event.latlng.lng }))
    layerRef.current = L.layerGroup().addTo(map)
    mapRef.current = map
    // A new map (first mount, or React re-creating it) still needs its first fit.
    fittedKey.current = Symbol('never fitted')
    pendingFit.current = null

    // The map needs to know when its box changes size (sidebars, dialogs, tabs).
    const observer = new ResizeObserver(() => {
      map.invalidateSize({ debounceMoveend: true })
      const box = containerRef.current
      if (pendingFit.current && box?.clientWidth && box.clientHeight) {
        fitTo(map, pendingFit.current.bounds, pendingFit.current.maxZoom)
        pendingFit.current = null
      }
    })
    observer.observe(containerRef.current)
    return () => {
      observer.disconnect()
      map.remove()
      mapRef.current = null
    }
  }, [zoomControl])

  // Redraw pins, lines and circles.
  useEffect(() => {
    const map = mapRef.current
    const layer = layerRef.current
    if (!map || !layer) return
    layer.clearLayers()
    const bounds = []

    for (const circle of circles) {
      if (circle.lat === null || circle.lat === undefined) continue
      L.circle([circle.lat, circle.lng], {
        radius: circle.radius,
        className: `vmap-circle vmap--${circle.tone ?? 'accent'}`,
        interactive: false,
      }).addTo(layer)
    }
    for (const line of lines) {
      if (!line.points?.length) continue
      L.polyline(line.points, {
        className: cn('vmap-line', `vmap--${line.tone ?? 'trail'}`, line.dashed && 'vmap-line--dashed', line.faded && 'vmap-line--faded'),
        interactive: false,
        smoothFactor: 1.5,
      }).addTo(layer)
      if (line.fit !== false) bounds.push(...line.points)
    }
    for (const marker of markers) {
      if (marker.lat === null || marker.lat === undefined) continue
      const leafletMarker = L.marker([marker.lat, marker.lng], {
        icon: markerIcon(marker),
        draggable: Boolean(marker.onDrag),
        keyboard: Boolean(marker.onClick),
        title: marker.title ?? '',
        zIndexOffset: marker.selected ? 1000 : marker.kind === 'me' ? 900 : marker.kind === 'person' ? 800 : 0,
        riseOnHover: true,
      })
      if (marker.title) leafletMarker.bindTooltip(marker.title, { direction: 'top', offset: [0, marker.kind === 'shop' || !marker.kind || marker.kind === 'stop' ? -34 : -18], className: 'vmap-tooltip' })
      if (marker.onClick) leafletMarker.on('click', () => marker.onClick())
      if (marker.onDrag) leafletMarker.on('dragend', (event) => marker.onDrag(event.target.getLatLng()))
      leafletMarker.addTo(layer)
      if (marker.fit !== false) bounds.push([marker.lat, marker.lng])
    }

    if (fittedKey.current !== fitKey) {
      fittedKey.current = fitKey
      const box = containerRef.current
      if (box.clientWidth && box.clientHeight) {
        fitTo(map, bounds, maxFitZoom)
        pendingFit.current = null
      } else {
        pendingFit.current = { bounds, maxZoom: maxFitZoom }
      }
    }
  }, [markers, lines, circles, fitKey, maxFitZoom])

  return (
    <div
      ref={containerRef}
      role="region"
      aria-label={ariaLabel}
      className={cn('vmap isolate z-0 overflow-hidden rounded-2xl border border-line bg-page', className)}
    />
  )
}
