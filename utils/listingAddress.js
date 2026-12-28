const cleanPart = (value) => String(value ?? "").replace(/\s+/g, " ").trim();

const includesPart = (haystack, needle) =>
  Boolean(needle) && haystack.toLowerCase().includes(needle.toLowerCase());

/**
 * Match the unlocked property-page address:
 * UnparsedAddress, plus postal code if missing, plus county/region at the end.
 */
export function formatFullListingAddress(listing = {}) {
  const streetLine = cleanPart(
    listing.UnparsedAddress || listing.unparsedAddress || listing.address
  );
  const postal = cleanPart(listing.PostalCode || listing.postalCode);
  const county = cleanPart(
    listing.CountyOrParish || listing.countyOrParish || listing.county
  );

  let address = streetLine;
  if (postal && !includesPart(address, postal)) {
    address = [address, postal].filter(Boolean).join(", ");
  }
  if (county && !includesPart(address, county)) {
    address = [address, county].filter(Boolean).join(", ");
  }
  return address;
}
