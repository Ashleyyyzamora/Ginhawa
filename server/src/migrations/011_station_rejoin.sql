-- A station that is already registered gets a new key only while the team allows it to rejoin (after its
-- memory was erased or its firmware reinstalled), so a copied enrollment secret cannot take over a station.
-- rejoin_until: end of the 30 minutes the team allowed; rejoin_requested_at: last refused attempt to rejoin.
ALTER TABLE devices ADD COLUMN rejoin_until timestamptz, ADD COLUMN rejoin_requested_at timestamptz;
