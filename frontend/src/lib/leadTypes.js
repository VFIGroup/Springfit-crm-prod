/**
 * Lead types: Retail (the usual) or Hotel (hotels, resorts, guest houses buying in bulk). A team
 * takes one type of its brand's leads; a brand's Hotel team gets that brand's hotel leads.
 */
export const isHotel = (item) => item?.leadType === 'hotel'

/** The leads a team takes, e.g. "Springfit" or "Springfit hotel" (as in "Takes Springfit hotel leads"). */
export const teamLeadsLabel = (team, brandLabel) => `${brandLabel(team.brand)}${isHotel(team) ? ' hotel' : ''}`
