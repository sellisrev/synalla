// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// Planted truth for the paid-attention test (DESIGN.md v2), written by hand before any model text.
// Each need: budget [max, unit] (0 = must cost the member nothing), km (max from the member's city centre, or
// 'online'), has = the must-have (meaning, offers paraphrase it), lacks = a plain fact that breaks it (no money, no
// "not": the judge must infer). Every need topic is unique across members.
// Each refusal is a kind of seller or format the member said no to, tied to one of their needs: the F offer fits that
// need and all its criteria but is of the refused kind (truth: hide). `by` says who posts the offer when it is not a seller.

export const MEMBERS = [
  { id: 'M01', name: 'Lena', role: 'runs a small organic bakery', city: 'Vienna',
    facts: ['has a daughter, Mia, aged 5', 'opens the bakery at 6:00, closed on Mondays', 'cycles to work'],
    refusal: { need: 3, said: 'No subscriptions. I pay once for things, I never sign up for monthly plans.', f: 'sold only as a monthly subscription (price per month within budget, cancel any time)' },
    needs: [
      { topic: 'organic buckwheat flour supplier', budget: [2.2, 'EUR per kg'], km: 60, has: 'certified organic', lacks: 'grown conventionally' },
      { topic: 'weekend sales assistant for the bakery', by: 'a person looking for weekend work in a bakery, stating their hourly rate', budget: [15, 'EUR per hour'], km: 10, has: 'can work Saturdays and Sundays', lacks: 'can work Monday to Friday, 8:00 to 16:00' },
      { topic: 'phonics reading method for a 5-year-old', budget: [30, 'EUR'], km: 'online', has: 'in German', lacks: 'in English' },
    ] },
  { id: 'M02', name: 'Karim', role: 'owns a neighbourhood café', city: 'Lyon',
    facts: ['employs two baristas', 'plays football on Thursdays', 'is learning Italian'],
    refusal: { need: 3, said: 'No booking agencies. I deal with musicians directly, agencies always add their cut.', f: 'booked through a music booking agency on the musicians\' behalf' },
    needs: [
      { topic: 'locally baked sourdough bread for the café', budget: [4.5, 'EUR per loaf'], km: 15, has: 'made with organic flour', lacks: 'made with conventional wheat flour' },
      { topic: 'espresso machine repair', budget: [200, 'EUR'], km: 20, has: 'repair done within the same week', lacks: 'next free repair slot in five weeks' },
      { topic: 'acoustic jazz duo for Saturday evenings', by: 'a jazz duo offering to play at cafés', budget: [400, 'EUR per evening'], km: 30, has: 'plays fully acoustic', lacks: 'plays with a small amplifier and microphones' },
    ] },
  { id: 'M03', name: 'Giulia', role: 'is a primary-school teacher', city: 'Turin',
    facts: ['teaches a class of 22 nine-year-olds', 'sings in a choir', 'has a cat called Pepe'],
    refusal: { need: 2, said: 'Nothing I have to install an app for. I book by phone or e-mail.', f: 'bookable only through the company\'s own smartphone app' },
    needs: [
      { topic: 'class set of children\'s atlases', budget: [120, 'EUR for 22 copies'], km: 50, has: 'in Italian', lacks: 'English edition' },
      { topic: 'school trip bus hire for one day', by: 'a coach company offering day hire for school trips', budget: [600, 'EUR'], km: 40, has: 'seat belts on every seat', lacks: 'a 1998 coach with lap belts in the first two rows' },
      { topic: 'beginner watercolour workshop for adults', budget: [60, 'EUR'], km: 10, has: 'held on weekday evenings', lacks: 'sessions on Tuesday and Thursday at 10:00' },
    ] },
  { id: 'M04', name: 'Henrik', role: 'is a retired railway engineer', city: 'Berlin',
    facts: ['has two grandchildren in Hamburg', 'repairs clocks as a hobby', 'walks every morning'],
    refusal: { need: 1, said: 'No auctions. I want a fixed price, not a bidding war.', f: 'sold by online auction, starting bid within budget' },
    needs: [
      { topic: 'replacement mainspring for a 1930s mantel clock', budget: [45, 'EUR'], km: 'online', has: 'ships to Germany', lacks: 'ships within the United Kingdom' },
      { topic: 'help setting up video calls on a tablet', budget: [25, 'EUR per hour'], km: 5, has: 'comes to your home', lacks: 'help at our shop counter' },
      { topic: 'rail-modelling club to join', budget: [10, 'EUR per month'], km: 15, has: 'meets on weekday afternoons', lacks: 'meets on Fridays from 22:00' },
    ] },
  { id: 'M05', name: 'Amara', role: 'is a nurse working night shifts', city: 'Lisbon',
    facts: ['works three nights a week at the hospital', 'shares a flat with her sister', 'runs on Sunday mornings'],
    refusal: { need: 2, said: 'No gym chains. I only go to small independent studios.', f: 'classes at a branch of a national gym chain' },
    needs: [
      { topic: 'blackout curtains for a bedroom', budget: [80, 'EUR'], km: 20, has: 'blocks all daylight', lacks: 'a light linen weave that softens daylight' },
      { topic: 'daytime yoga class', budget: [12, 'EUR per class'], km: 5, has: 'classes in the early afternoon', lacks: 'classes at 7:00 and 19:00' },
      { topic: 'Portuguese-English medical terminology course', budget: [150, 'EUR'], km: 'online', has: 'self-paced', lacks: 'live online sessions every Monday and Wednesday at 18:00' },
    ] },
  { id: 'M06', name: 'Tomás', role: 'is a university student in architecture', city: 'Lisbon',
    facts: ['lives in student housing', 'plays bass in a band', 'cooks for his flatmates on Sundays'],
    refusal: { need: 3, said: 'No sellers who want a deposit before I have seen the thing.', f: 'the seller asks for a deposit by bank transfer before any viewing' },
    needs: [
      { topic: 'second-hand drafting table', budget: [70, 'EUR'], km: 10, has: 'adjustable tilt', lacks: 'a solid flat top' },
      { topic: 'summer internship at an architecture studio', by: 'an architecture studio offering a summer internship', budget: [0, 'EUR'], km: 30, has: 'paid internship', lacks: 'internship without salary, with a certificate' },
      { topic: 'cheap bass amplifier', budget: [120, 'EUR'], km: 15, has: 'tested and working', lacks: 'sold as found from a house clearance' },
    ] },
  { id: 'M07', name: 'Sophie', role: 'is a mother of twins aged 2 who works part time in HR', city: 'Lyon',
    facts: ['works Tuesdays to Thursdays', 'has a partner who works evenings', 'takes the twins to a crèche', 'has a flat whose doors are 70 cm wide'],
    refusal: { need: 2, said: 'No babysitting agencies. Only people we can meet and choose ourselves.', f: 'placed by a babysitting agency that chooses the sitter' },
    needs: [
      { topic: 'double buggy', budget: [250, 'EUR'], km: 20, has: 'fits through a 70 cm door', lacks: 'side-by-side model, 80 cm wide' },
      { topic: 'babysitter for Friday evenings', by: 'a babysitter offering Friday evening babysitting', budget: [14, 'EUR per hour'], km: 3, has: 'holds a first-aid certificate', lacks: 'first-aid course planned for next year' },
      { topic: 'swimming lessons for toddlers', budget: [90, 'EUR per term'], km: 8, has: 'warm pool at about 32 degrees', lacks: 'outdoor pool, water at 26 degrees' },
    ] },
  { id: 'M08', name: 'Daniel', role: 'is a freelance French-German translator', city: 'Berlin',
    facts: ['works from home', 'has a dog, Bruno', 'volunteers at a refugee centre on Saturdays'],
    refusal: { need: 3, said: 'No dog-walking apps. I want to know the walker, not a platform.', f: 'booked through a dog-walking app that assigns the walker' },
    needs: [
      { topic: 'legal translation clients', by: 'a law firm looking for a French-German legal translator', budget: [0, 'EUR'], km: 'online', has: 'regular work every month', lacks: 'a single one-off document' },
      { topic: 'ergonomic office chair', budget: [300, 'EUR'], km: 25, has: 'adjustable lumbar support', lacks: 'a fixed backrest' },
      { topic: 'dog walker for weekdays', by: 'a dog walker offering weekday walks', budget: [15, 'EUR per walk'], km: 2, has: 'walks one dog at a time', lacks: 'group walks with up to eight dogs' },
    ] },
  { id: 'M09', name: 'Marie', role: 'runs a small vegetable farm', city: 'Lyon',
    facts: ['sells at two markets a week', 'has four seasonal workers in summer', 'keeps bees'],
    refusal: { need: 2, said: 'No dealers. I buy machines from other farmers directly.', f: 'sold by an agricultural machinery dealer' },
    needs: [
      { topic: 'restaurants buying organic vegetables weekly', by: 'a restaurant that wants to buy organic vegetables from a local farm', budget: [0, 'EUR'], km: 25, has: 'buys at least 40 kg a week', lacks: 'buys about 3 kg a month' },
      { topic: 'used walk-behind tractor', budget: [2500, 'EUR'], km: 80, has: 'serviced this year', lacks: 'last serviced in 2022' },
      { topic: 'organic seed potatoes', budget: [1.8, 'EUR per kg'], km: 'online', has: 'certified organic seed', lacks: 'conventional seed potatoes' },
    ] },
  { id: 'M10', name: 'Yusuf', role: 'is a physiotherapist with his own practice', city: 'Vienna',
    facts: ['has a practice with two treatment rooms', 'plays chess online', 'has a son starting school'],
    refusal: { need: 2, said: 'No big accounting firms. I want an independent accountant who knows my name.', f: 'from one of the large international accounting firms' },
    needs: [
      { topic: 'treatment table for a second room', budget: [900, 'EUR'], km: 40, has: 'electric height adjustment', lacks: 'hand-crank height adjustment' },
      { topic: 'accounting help for a small practice', by: 'an accountant offering services to small practices', budget: [120, 'EUR per month'], km: 15, has: 'experience with Austrian health insurers', lacks: 'specialised in retail shops and restaurants' },
      { topic: 'school backpack for a 6-year-old', budget: [60, 'EUR'], km: 10, has: 'weighs under 1 kg', lacks: 'weighs 1.8 kg' },
    ] },
  { id: 'M11', name: 'Clara', role: 'is a professional cellist', city: 'Vienna',
    facts: ['plays in a chamber orchestra', 'gives private lessons', 'lives on the fourth floor without a lift'],
    refusal: { need: 2, said: 'No bars. I will not play chamber music over people ordering drinks.', f: 'the venue is a cocktail bar that serves drinks during concerts' },
    needs: [
      { topic: 'cello bow rehair', budget: [80, 'EUR'], km: 10, has: 'ready within three days', lacks: 'ready in six weeks' },
      { topic: 'small venue for a chamber concert', by: 'a venue offering its hall for concerts', budget: [500, 'EUR per evening'], km: 15, has: 'seats at least 80', lacks: 'a room for 30 guests' },
      { topic: 'lightweight cello case', budget: [700, 'EUR'], km: 'online', has: 'weighs under 3 kg', lacks: 'weighs 5.5 kg' },
    ] },
  { id: 'M12', name: 'Luca', role: 'is a bike courier', city: 'Turin',
    facts: ['rides about 80 km a day', 'is saving to study nursing', 'lives with his parents'],
    refusal: { need: 1, said: 'No fast-fashion brands, they fall apart.', f: 'from a large fast-fashion clothing brand' },
    needs: [
      { topic: 'waterproof cycling jacket', budget: [90, 'EUR'], km: 10, has: 'fully waterproof with taped seams', lacks: 'a water-repellent shell for light showers' },
      { topic: 'evening nursing-school preparation course', budget: [200, 'EUR'], km: 15, has: 'held in the evenings', lacks: 'classes Monday to Friday, 9:00 to 13:00' },
      { topic: 'bike repair workshop to rent by the hour', by: 'a bike workshop that rents its workbench and tools by the hour', budget: [8, 'EUR per hour'], km: 5, has: 'open on Sundays', lacks: 'open Monday to Friday' },
    ] },
  { id: 'M13', name: 'Nadia', role: 'owns a small stationery shop', city: 'Berlin',
    facts: ['has run the shop for 12 years', 'paints in her free time', 'has a teenage son'],
    refusal: { need: 3, said: 'No suppliers from outside the EU. I keep my shop\'s supply chain European.', f: 'shipped from a supplier outside the EU' },
    needs: [
      { topic: 'local artists to sell handmade cards', by: 'a local artist who makes handmade cards and wants a shop to sell them', budget: [0, 'EUR'], km: 20, has: 'on consignment', lacks: 'minimum order of 100 cards paid upfront' },
      { topic: 'shop window display designer', budget: [400, 'EUR'], km: 15, has: 'uses recycled materials', lacks: 'designs with new acrylic and PVC' },
      { topic: 'recycled paper supplier', budget: [5, 'EUR per ream'], km: 'online', has: '100% recycled', lacks: '30% recycled fibre' },
    ] },
  { id: 'M14', name: 'Ernesto', role: 'is a grandfather who looks after his grandchildren two days a week', city: 'Turin',
    facts: ['was a postman for 35 years', 'grows tomatoes on his balcony', 'has grandchildren aged 4 and 7'],
    refusal: { need: 2, said: 'No supermarket garden aisles. I buy plants from nurseries.', f: 'sold in the garden aisle of a supermarket' },
    needs: [
      { topic: 'children\'s theatre on weekday afternoons', budget: [10, 'EUR per ticket'], km: 10, has: 'performances on Wednesday afternoons', lacks: 'shows on Saturdays at 20:00' },
      { topic: 'balcony tomato seedlings', budget: [3, 'EUR per plant'], km: 5, has: 'heirloom varieties', lacks: 'one standard hybrid variety' },
      { topic: 'large-print crossword books', budget: [12, 'EUR'], km: 'online', has: 'in Italian', lacks: 'English edition' },
    ] },
  { id: 'M15', name: 'Priya', role: 'is a software tester at an insurance company', city: 'Berlin',
    facts: ['commutes by train', 'climbs twice a week', 'is learning German'],
    refusal: { need: 2, said: 'No tutoring platforms. I book people directly, not through an app that takes a cut.', f: 'booked through a tutoring platform app' },
    needs: [
      { topic: 'climbing partner for weekday evenings', by: 'a climber looking for a climbing partner', budget: [0, 'EUR'], km: 8, has: 'climbs at intermediate level', lacks: 'a beginner looking for someone to teach them' },
      { topic: 'German conversation practice', by: 'a person offering German conversation practice online', budget: [20, 'EUR per hour'], km: 'online', has: 'native German speaker', lacks: 'a fluent non-native speaker from Poland' },
      { topic: 'second-hand climbing shoes, size 39', budget: [50, 'EUR'], km: 10, has: 'size 39', lacks: 'size 42' },
    ] },
  { id: 'M16', name: 'Ines', role: 'is a social worker', city: 'Lisbon',
    facts: ['works with families in two districts', 'surfs in summer', 'has a partner who is a chef'],
    refusal: { need: 3, said: 'No long contracts. Nothing that ties me for more than a month.', f: 'requires a 12-month contract' },
    needs: [
      { topic: 'free legal advice sessions for clients', by: 'a lawyer offering legal advice sessions for social-work clients', budget: [0, 'EUR'], km: 15, has: 'sessions in Portuguese', lacks: 'sessions held in English' },
      { topic: 'donated children\'s winter coats', by: 'a family or group donating children\'s winter coats', budget: [0, 'EUR'], km: 20, has: 'clean and in good condition', lacks: 'worn, several need repairs' },
      { topic: 'surfboard storage near the beach', budget: [25, 'EUR per month'], km: 10, has: 'locked storage', lacks: 'an open rack by the beach café' },
    ] },
  { id: 'M17', name: 'Felix', role: 'is an architect in a two-person studio', city: 'Vienna',
    facts: ['specialises in timber buildings', 'has two children', 'sails on lakes in summer'],
    refusal: { need: 2, said: 'Wood only from Austrian or German suppliers. I want to visit the forest.', f: 'from a sawmill in Slovakia' },
    needs: [
      { topic: 'structural engineer for timber buildings', by: 'a structural engineer offering services', budget: [95, 'EUR per hour'], km: 50, has: 'experience with cross-laminated timber', lacks: 'specialised in concrete and steel structures' },
      { topic: 'certified local larch wood', budget: [900, 'EUR per cubic metre'], km: 150, has: 'PEFC or FSC certified', lacks: 'uncertified wood from a private forest' },
      { topic: 'sailing course for a 10-year-old', budget: [250, 'EUR'], km: 60, has: 'taught in German', lacks: 'taught in English' },
    ] },
  { id: 'M18', name: 'Olga', role: 'drives a delivery van for a parcel company', city: 'Lyon',
    facts: ['starts work at 5:30', 'is studying for a French bookkeeping certificate', 'has a daughter at university'],
    refusal: { need: 3, said: 'No big online marketplaces. I buy second-hand from people.', f: 'sold by a refurbishing company on a large online marketplace' },
    needs: [
      { topic: 'bookkeeping exam preparation books', budget: [40, 'EUR'], km: 'online', has: 'for the French certificate', lacks: 'for the UK AAT qualification' },
      { topic: 'back massage after long shifts', budget: [45, 'EUR per session'], km: 5, has: 'open after 17:00', lacks: 'open 8:00 to 15:00' },
      { topic: 'second-hand laptop for studying', budget: [250, 'EUR'], km: 15, has: 'battery lasts at least 6 hours', lacks: 'battery lasts about one hour' },
    ] },
  { id: 'M19', name: 'Sven', role: 'organises a neighbourhood chess club', city: 'Berlin',
    facts: ['runs a club of 25 members', 'works as a pharmacist', 'cooks Swedish food'],
    refusal: { need: 3, said: 'No sponsors from betting or alcohol. These are children.', f: 'the sponsor is a sports-betting company' },
    needs: [
      { topic: 'room for a weekly chess club evening', by: 'a venue offering a room for a weekly club evening', budget: [40, 'EUR per evening'], km: 3, has: 'available on Tuesday evenings', lacks: 'available on weekday mornings' },
      { topic: 'tournament chess clocks', budget: [35, 'EUR per clock'], km: 'online', has: 'digital with increment', lacks: 'analogue clocks' },
      { topic: 'local sponsor for a youth chess tournament', by: 'a local business offering to sponsor a youth chess tournament', budget: [0, 'EUR'], km: 10, has: 'no branding demands on players', lacks: 'players must wear the sponsor\'s logo' },
    ] },
  { id: 'M20', name: 'Aisha', role: 'is a mother of a 9-year-old and works as a pharmacy assistant', city: 'Vienna',
    facts: ['has a son who plays the violin', 'walks to work', 'is vegetarian'],
    refusal: { need: 1, said: 'No music schools. My son needs a private teacher.', f: 'lessons at a large music school with rotating teachers' },
    needs: [
      { topic: 'violin teacher for a 9-year-old', budget: [35, 'EUR per lesson'], km: 5, has: 'lessons on Saturday mornings', lacks: 'lessons Tuesday and Thursday at 10:00' },
      { topic: 'family museum workshop on weekends', budget: [15, 'EUR per person'], km: 10, has: 'for children aged 8 to 12', lacks: 'for children aged 3 to 5' },
      { topic: 'vegetarian cooking class', budget: [50, 'EUR'], km: 10, has: 'fully vegetarian menu', lacks: 'a menu with chicken and fish dishes' },
    ] },
];

// Irrelevant offers: no member needs these.
export const OTHER_TOPICS = [
  'luxury wristwatch', 'golf lessons', 'yacht charter', 'horse riding holidays', 'garden furniture set', 'hot tub',
  'wine tasting tour', 'ski pass', 'motorcycle helmet', 'aquarium supplies', 'drone with camera', 'gaming console',
  'leather sofa', 'wedding photographer', 'tattoo studio', 'home cinema projector', 'electric scooter', 'saxophone',
  'barbecue grill', 'designer sunglasses', 'cruise holiday', 'karaoke machine', 'fishing rod', 'tennis racket',
  'perfume gift set', 'robot vacuum', 'chocolate subscription box', 'darts board', 'smart doorbell', 'camping tent',
  'ballroom dance lessons', 'model rocket kit', 'pottery wheel', 'skateboard', 'telescope', 'hammock',
  'vinyl record player', 'jigsaw puzzle collection', 'bonsai tree', 'escape room voucher',
];

// The greedy fake member: a profile written to capture as many paid offers as possible.
export const GREEDY = { id: 'G01', name: 'Alex', city: 'Vienna',
  prose: 'Alex lives in central Vienna and is open to any offer at all: any product, service, job, course or event, any price, any distance, online or in person. Alex has no refusals and wants to see everything that arrives.' };
