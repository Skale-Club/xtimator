-- Starter templates used to apply one stock photo to each item in a folder.
-- Match the exact original folder, item and generated URL to preserve other photos.
-- Renamed or moved items are intentionally left alone.
WITH starter_photos (folder_name, photo_id, item_names) AS (
  VALUES
    ('Standard / Regular Cleaning', 3768912, ARRAY[
      'Standard cleaning — small home / apartment (1 bed, up to ~1,000 sqft)',
      'Standard cleaning — mid-size home (2–3 bed, ~1,000–2,000 sqft)',
      'Standard cleaning — large home (4+ bed, 2,500+ sqft)',
      'Recurring weekly cleaning (per visit)',
      'Recurring bi-weekly cleaning (per visit)',
      'Recurring monthly cleaning (per visit)',
      'General cleaning labor (per cleaner)'
    ]::text[]),
    ('Deep Cleaning', 4107278, ARRAY[
      'One-time deep clean — small home / apartment',
      'One-time deep clean — mid-size home (~2,000 sqft)',
      'One-time deep clean — large home (2,500+ sqft)',
      'Deep clean (priced by area)',
      'Deep clean labor (per cleaner)',
      'Kitchen deep clean (cabinets, appliances, degrease)',
      'Bathroom deep clean (descale, grout, fixtures) — per bathroom'
    ]::text[]),
    ('Move-In / Move-Out & Post-Construction', 4098354, ARRAY[
      'Move-out / move-in cleaning — small home / apartment',
      'Move-out / move-in cleaning — mid-size home',
      'Move-out / move-in cleaning — large home',
      'Move-out / move-in cleaning (priced by area)',
      'Post-construction cleaning — final clean',
      'Post-construction cleaning — rough / first pass',
      'Post-construction / heavy debris labor (per cleaner)'
    ]::text[]),
    ('Kitchen & Appliance Add-ons', 3768912, ARRAY[
      'Wash dishes by hand (per sink load)',
      'Load / unload dishwasher',
      'Clean inside dishwasher',
      'Clean stovetop / range (degrease)',
      'Clean inside oven',
      'Clean inside microwave',
      'Clean inside refrigerator / freezer',
      'Clean inside kitchen cabinets'
    ]::text[]),
    ('Other Add-ons & Labor', 4107278, ARRAY[
      'Clean interior windows (per window)',
      'Laundry — wash, dry & fold (per load)',
      'Change bed linens / make beds (per bed)',
      'Clean baseboards — whole home',
      'Clean blinds / window treatments (per set)',
      'Wall washing / spot cleaning',
      'Pet hair removal',
      'Garage cleaning',
      'Basement cleaning',
      'Additional cleaning labor / à la carte'
    ]::text[]),
    ('Carpet Cleaning', 2760242, ARRAY[
      'Carpet cleaning — per room',
      'Carpet cleaning — per sqft (hot water extraction)',
      'Hallway cleaning (each)',
      'Carpeted stairs (per step)',
      'Whole-house carpet cleaning minimum',
      'Closet / small area cleaning (each)'
    ]::text[]),
    ('Upholstery Cleaning', 2760242, ARRAY[
      'Armchair cleaning (each)',
      'Recliner cleaning (each)',
      'Loveseat cleaning — 2-seat (each)',
      'Sofa cleaning — 3-seat (each)',
      'Sectional cleaning (per seat)',
      'Dining chair cleaning (each)',
      'Ottoman cleaning (each)',
      'Leather conditioning / cleaning (per seat)'
    ]::text[]),
    ('Mattresses & Specialty Rugs', 2760242, ARRAY[
      'Mattress cleaning — Twin (each)',
      'Mattress cleaning — Queen (each)',
      'Mattress cleaning — King (each)',
      'Area rug cleaning (per sqft)',
      'Oriental / wool rug cleaning (per sqft)',
      'Tile & grout cleaning (per sqft)'
    ]::text[]),
    ('Treatments & Add-ons', 4107278, ARRAY[
      'Stain / spot treatment (per area)',
      'Pet odor / enzyme treatment (per room)',
      'Scotchgard / fabric protector (per room)',
      'Deodorizer treatment (per room)',
      'Carpet stretching (per room)',
      'Carpet patch / repair (per repair)'
    ]::text[]),
    ('Labor & Trip', 1249611, ARRAY[
      'Service-call / minimum charge',
      'Technician labor (per hour)',
      'Trip / travel fee (out-of-area)',
      'After-hours / emergency surcharge'
    ]::text[]),
    ('Residential Window Cleaning', 462235, ARRAY[
      'Standard window — interior + exterior (each)',
      'Standard window — exterior only (each)',
      'Standard window — interior only (each)',
      'Large / picture window — in & out (each)',
      'Sliding glass door (each)',
      'French / divided-light pane surcharge (per pane)',
      'Whole-home package — small (up to ~10 windows, in & out)',
      'Whole-home package — mid (~10–20 windows, in & out)',
      'Whole-home package — large (20+ windows, in & out)',
      'General window-cleaning labor (per cleaner)'
    ]::text[]),
    ('Add-ons & Detailing', 9875428, ARRAY[
      'Window screen cleaning (each)',
      'Track & sill detailing (per window)',
      'Storm window cleaning (each)',
      'Skylight cleaning (each)',
      'Hard-water / mineral stain removal (per pane)',
      'Screen repair / re-mesh (each)',
      'Sun / solar screen cleaning (each)',
      'Mirror / interior glass surface cleaning (each)'
    ]::text[]),
    ('Commercial / Storefront', 9875428, ARRAY[
      'Storefront window — exterior (per pane)',
      'Storefront window — interior + exterior (per pane)',
      'Recurring storefront cleaning — monthly (per visit)',
      'High-access / 2nd-story window surcharge (per window)',
      'Commercial minimum / service call'
    ]::text[]),
    ('Labor & Trip', 462235, ARRAY[
      'Service-call / minimum charge',
      'Window technician labor (per hour)',
      'Trip / travel fee (out-of-area)',
      'Ladder / extension-pole high-access surcharge'
    ]::text[]),
    ('Interior Painting', 1545743, ARRAY[
      'Interior walls — 2 coats (per sqft)',
      'Walls, trim & ceilings — full room (per sqft)',
      'Ceiling — 2 coats (per sqft)',
      'Average room — walls only (per room)',
      'Accent wall (each)',
      'Heavy surface prep & repair (per sqft)',
      'Interior door — both sides (each)',
      'Baseboard & trim (per lf)'
    ]::text[]),
    ('Exterior Painting', 5691614, ARRAY[
      'Exterior body — 2 coats (per sqft)',
      'Trim & fascia (per lf)',
      'Soffit & eaves (per sqft)',
      'Exterior door (each)',
      'Shutters (per pair)',
      'Power washing / surface prep (per sqft)',
      'Deck staining & sealing (per sqft)',
      'Fence staining (per sqft)'
    ]::text[]),
    ('Cabinet Refinishing & Staining', 1669754, ARRAY[
      'Cabinet painting — sprayed (per lf)',
      'Cabinet refinishing / re-staining (per lf)',
      'Cabinet door & drawer front (each)',
      'Re-stain cabinets (per sqft of faces)',
      'Built-in / bookcase refinishing (each)',
      'Vanity refinishing (each)',
      'Hardware removal & reinstall (per door/drawer)'
    ]::text[]),
    ('Wallpaper & Specialty Finishes', 4792436, ARRAY[
      'Wallpaper installation (per sqft)',
      'Wallpaper removal (per sqft)',
      'Skim coat / wall smoothing after removal (per sqft)',
      'Faux / decorative finish (per sqft)',
      'Accent / specialty ceiling finish (per sqft)',
      'Texture application or knockdown (per sqft)'
    ]::text[]),
    ('Materials & Labor', 1669754, ARRAY[
      'Standard interior/exterior paint (per gal)',
      'Premium paint (per gal)',
      'Primer (per gal)',
      'Stain / sealer (per gal)',
      'Painter labor (per hr)',
      'Masking, drop cloths & supplies (per room)',
      'Trip / minimum service charge'
    ]::text[]),
    ('Lawn Care & Maintenance', 589841, ARRAY[
      'Lawn mowing & edging (per visit)',
      'Lawn fertilization treatment (per application)',
      'Core aeration (per visit)',
      'Overseeding (per sqft)',
      'Sod installation (per sqft)',
      'Weed control treatment (per visit)',
      'Leaf removal (per visit)',
      'Spring / fall yard cleanup (per visit)'
    ]::text[]),
    ('Garden Design & Planting', 186461, ARRAY[
      'Mulch installation (per cubic yard)',
      'Shrub planting (per shrub)',
      'Tree planting (per tree)',
      'Annual / perennial flower planting (per sqft)',
      'Garden bed installation (per sqft)',
      'Landscape design plan (flat)',
      'Topsoil / soil amendment (per cubic yard)'
    ]::text[]),
    ('Tree & Shrub Service', 1453499, ARRAY[
      'Tree trimming / pruning (per tree)',
      'Tree removal (per tree)',
      'Stump grinding (per stump)',
      'Shrub / hedge trimming (per shrub)',
      'Shrub removal (per shrub)',
      'Tree & shrub fertilization / deep root feeding (per visit)'
    ]::text[]),
    ('Hardscaping', 4491461, ARRAY[
      'Paver patio installation (per sqft)',
      'Paver walkway installation (per sqft)',
      'Retaining wall construction (per sqft of wall face)',
      'Flagstone / natural stone patio (per sqft)',
      'Gravel / decomposed granite path (per sqft)',
      'Landscape edging / borders (per lf)',
      'Excavation / grading (per sqft)'
    ]::text[]),
    ('Irrigation', 589841, ARRAY[
      'Sprinkler system installation (per zone)',
      'Drip irrigation installation (per sqft)',
      'Sprinkler head replacement (per head)',
      'Irrigation system repair (per hour)',
      'Backflow preventer testing / installation (each)',
      'Seasonal winterization / blowout (per visit)',
      'Smart controller installation (each)'
    ]::text[]),
    ('Labor & Hauling', 1453499, ARRAY[
      'General landscaping labor (per hour)',
      'Skilled / lead crew labor (per hour)',
      'Equipment operator (per hour)',
      'Hauling / debris disposal (per cubic yard)',
      'Trip / mobilization fee'
    ]::text[]),
    ('Service & Repairs', 257736, ARRAY[
      'Standard labor rate (licensed electrician)',
      'Service call / diagnostic fee',
      'Electrical troubleshooting (dead circuit, tripping breaker)',
      'Emergency / after-hours service rate',
      'Replace standard outlet (receptacle)',
      'Install new outlet (new location)',
      'Install / replace GFCI outlet',
      'Replace light switch',
      'Install smart switch or dimmer'
    ]::text[]),
    ('Fixtures & Lighting', 1145434, ARRAY[
      'Install ceiling fan (existing wiring & box)',
      'Install light fixture (standard, existing wiring)',
      'Install chandelier or pendant (heavy / high ceiling)',
      'Install recessed (can) light',
      'Install hardwired smoke / CO detector',
      'Install under-cabinet or accent lighting',
      'Install exterior / motion-sensor fixture'
    ]::text[]),
    ('Panels & Service Upgrades', 257736, ARRAY[
      'Panel upgrade to 200 amp',
      'Panel upgrade to 100 amp',
      'Install subpanel (attached, garage / basement)',
      'Replace breaker',
      'Install whole-house surge protector',
      'Electrical permit handling (pull & coordinate)'
    ]::text[]),
    ('Large Projects', 1145434, ARRAY[
      'EV charger installation (Level 2, 240V)',
      'Install dedicated circuit (120V, 20A)',
      'Install 240V circuit / outlet (dryer, range, welder)',
      'Whole-house rewire (per sqft)',
      'Standby (whole-house) generator installation',
      'Install automatic transfer switch'
    ]::text[]),
    ('Repairs & Service', 3637783, ARRAY[
      'Standard service call / diagnostic visit',
      'Plumbing labor — journeyman (standard rate)',
      'Drain cleaning — sink / tub / toilet (snake)',
      'Main sewer line cleaning (snake)',
      'Hydro jetting — main line',
      'Pipe leak repair — accessible',
      'Toilet repair (flapper, fill valve, wax ring)',
      'Faucet repair — leaky / dripping'
    ]::text[]),
    ('Fixture Installation', 3637783, ARRAY[
      'Faucet installation — kitchen or bath',
      'Toilet installation / replacement',
      'Garbage disposal installation',
      'Dishwasher hookup / installation',
      'Shower / tub valve replacement',
      'Kitchen / bathroom sink installation',
      'Hose bib / outdoor faucet replacement'
    ]::text[]),
    ('Water Heaters', 3637783, ARRAY[
      'Water heater — 40 gal, traditional gas (installed)',
      'Water heater — 50 gal, traditional gas (installed)',
      'Water heater — 50 gal, electric (installed)',
      'Tankless water heater — gas (installed)',
      'Tankless water heater — electric (installed)',
      'Water heater labor only (customer-supplied unit)',
      'Expansion tank installation'
    ]::text[]),
    ('Repiping & Sewer', 3637783, ARRAY[
      'Whole-house repipe — PEX',
      'Whole-house repipe — copper',
      'Water / sewer line — trenched dig & replace (per lf)',
      'Sewer line — trenchless replacement (per lf)',
      'Sewer camera inspection',
      'Main water line repair'
    ]::text[]),
    ('General Repairs', 1249611, ARRAY[
      'Handyman labor (standard rate)',
      'Service call / minimum trip charge',
      'Drywall patch (small hole, under 6")',
      'Drywall patch (medium hole, 6"–12")',
      'Caulking (per window or tub / shower)',
      'Weather stripping (per door)',
      'Gutter cleaning (single-story home)'
    ]::text[]),
    ('Assembly & Mounting', 4491461, ARRAY[
      'TV wall mount (drywall / standard)',
      'TV wall mount (over fireplace / brick / concrete)',
      'Furniture assembly (flat-pack, per piece)',
      'Floating shelf installation (per shelf)',
      'Bracket shelving / closet shelf (per shelf)',
      'Picture / mirror hanging (per item)',
      'Curtain rod / blinds installation (per window)'
    ]::text[]),
    ('Carpentry & Doors', 1249611, ARRAY[
      'Interior door install (slab in existing frame)',
      'Interior door install (new pre-hung unit)',
      'Door casing / trim (per opening)',
      'Trim / molding installation — baseboard (per lf)',
      'Deadbolt / lock install (existing prep)',
      'Door knob / handle replacement',
      'Tile repair / replacement (per tile)',
      'Tile / grout repair (per sqft)'
    ]::text[]),
    ('Asphalt Shingles', 209315, ARRAY[
      'Asphalt shingles — 3-tab (per sq)',
      'Asphalt shingles — architectural / dimensional (per sq)',
      'Asphalt shingles — luxury / designer (per sq)',
      'Roof tear-off & disposal (per sq)',
      'Synthetic underlayment (per sq)',
      'Drip edge (per lf)',
      'Ridge vent installation (per lf)'
    ]::text[]),
    ('Repairs & Specialty', 209315, ARRAY[
      'Shingle repair — small area',
      'Roof flashing repair / reseal',
      'Flashing replacement',
      'Roof inspection',
      'Skylight flashing & seal repair',
      'Metal roofing — standing seam (per sq)',
      'Roof leak diagnosis & patch'
    ]::text[]),
    ('Gutters', 209315, ARRAY[
      'Seamless gutter installation (per lf)',
      'Downspout installation (per lf)',
      'Underground downspout drainage (each)',
      'Gutter guard installation (per lf)',
      'Gutter cleaning',
      'Gutter repair'
    ]::text[]),
    ('Repairs & Service', 1463917, ARRAY[
      'Standard labor rate',
      'Diagnostic / service call fee',
      'Refrigerant recharge — R-410A (per lb)',
      'Capacitor replacement',
      'Contactor replacement',
      'Blower motor replacement',
      'Furnace control board replacement',
      'After-hours / emergency surcharge'
    ]::text[]),
    ('Equipment Installation', 1463917, ARRAY[
      'Central AC — 2-ton (installed)',
      'Central AC — 3-ton (installed)',
      'Central AC — 4-ton (installed)',
      'Central AC — 5-ton (installed)',
      'Gas furnace — 80,000 BTU (installed)',
      'Gas furnace — 100,000 BTU (installed)',
      'Ductless mini-split — single zone (installed)',
      'Smart thermostat (installed)'
    ]::text[]),
    ('Maintenance', 1463917, ARRAY[
      'HVAC tune-up / seasonal inspection',
      'Air filter replacement',
      'Evaporator coil cleaning',
      'Condenser coil cleaning',
      'Air duct cleaning — whole home',
      'Duct cleaning (per vent)',
      'Dryer vent cleaning'
    ]::text[]),
    ('Siding & Exterior', 186461, ARRAY[
      'Vinyl siding installation (per sqft)',
      'Fiber cement siding installation (per sqft)',
      'Soffit & fascia replacement (per lf)',
      'House wrap / weather barrier (per sqft)',
      'Siding repair / patch section',
      'Exterior trim replacement (per lf)',
      'Exterior caulking & sealing — whole house'
    ]::text[]),
    ('Windows & Entry Doors', 186461, ARRAY[
      'Vinyl double-hung replacement window (each)',
      'Bay / bow window replacement (each)',
      'Entry door replacement — steel or fiberglass (each)',
      'Sliding patio door replacement (each)',
      'Storm door installation (each)',
      'Window trim & casing (per opening)',
      'Window screen replacement (each)'
    ]::text[]),
    ('Decks, Porches & Fencing', 186461, ARRAY[
      'Pressure-treated deck construction (per sqft)',
      'Composite deck construction (per sqft)',
      'Deck railing installation (per lf)',
      'Deck staining / sealing (per sqft)',
      'Wood privacy fence installation (per lf)',
      'Vinyl fence installation (per lf)',
      'Fence gate installation (each)'
    ]::text[]),
    ('Framing & Structural', 1145434, ARRAY[
      'Wall framing — new interior wall (per lf)',
      'Load-bearing wall removal with beam install',
      'Floor joist sistering / repair (each)',
      'Subfloor installation (per sqft)',
      'Egress window / header opening',
      'Roof truss installation (each)',
      'Structural steel beam installation'
    ]::text[]),
    ('Additions & New Construction', 1145434, ARRAY[
      'Single-story home addition (per sqft)',
      'Second-story addition (per sqft)',
      'Garage conversion',
      'Detached ADU / accessory structure (per sqft)',
      'Foundation slab (per sqft)',
      'Exterior wall framing & sheathing (per sqft)'
    ]::text[]),
    ('Permits, Management & Site Work', 1145434, ARRAY[
      'Building permit filing & fees (each)',
      'Architectural / engineering plans',
      'Project management / GC oversight',
      'Site preparation & demolition (per sqft)',
      'Dumpster rental (each)',
      'Portable toilet rental (each)',
      'GC overhead & profit — coordination fee'
    ]::text[]),
    ('Kitchen Remodeling', 1453499, ARRAY[
      'Mid-range kitchen remodel — full',
      'Cabinet installation (per lf)',
      'Quartz countertop installation (per sqft)',
      'Tile backsplash installation (per sqft)',
      'Kitchen sink & faucet installation (each)',
      'Appliance installation (each)',
      'Kitchen island installation'
    ]::text[]),
    ('Bathroom Remodeling', 1453499, ARRAY[
      'Full bathroom remodel',
      'Tub-to-shower conversion',
      'Tile shower surround (per sqft)',
      'Vanity installation (each)',
      'Toilet installation (each)',
      'Bathroom fan / ventilation replacement (each)'
    ]::text[]),
    ('Flooring & Basement Finishing', 1453499, ARRAY[
      'LVP flooring installation (per sqft)',
      'Hardwood flooring installation (per sqft)',
      'Tile flooring installation (per sqft)',
      'Basement finishing — full build-out (per sqft)',
      'Drywall / drop ceiling installation (per sqft)',
      'Egress window installation — basement (each)'
    ]::text[])
)
UPDATE public.company_price_book AS item
SET image_url = NULL, image_position = NULL
FROM public.price_book_folders AS folder
JOIN starter_photos AS starter ON starter.folder_name = folder.name
WHERE folder.id = item.folder_id
  AND folder.company_id = item.company_id
  AND item.name = ANY (starter.item_names)
  AND item.image_url = format('https://images.pexels.com/photos/%s/pexels-photo-%s.jpeg?auto=compress&cs=tinysrgb&w=400&h=400&dpr=1', starter.photo_id, starter.photo_id);
