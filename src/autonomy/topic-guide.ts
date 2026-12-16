// Search leads are questions. A source-backed episode still has to pass the
// same claim, independent publisher, audience and release checks as any other.
export type Topic = { id: string; group: string; label: string; pitch: string; query: string; approach: string };
type Series = [string, string, Array<[string, string, string, string]>];
const series: Series[] = [
  ['Gold & geology', 'Compare geological surveys, historic maps and dates. A past discovery conveys neither present yield nor access rights.', [
    ['gold-alabama','Gold mining in Alabama','Did the California gold rush end Alabama’s first gold boom?', 'USGS Alabama Arbacoochee Goldville California gold rush historical gold districts'],
    ['gold-helena','Montana’s Last Chance Gulch','Did gold claims draw the bends in downtown Helena?', 'Montana Historical Society Helena Last Chance Gulch original mining claims crooked street maps'],
    ['gold-circuits','Gold in circuit boards','Could a retired phone end up in a gold ring?', 'Royal Mint gold printed circuit boards jewellery e-waste EPA recycled electronics'],
    ['gold-rivers','Gold and vanished rivers','How do geologists map a river that disappeared millions of years ago?', 'USGS placer gold buried ancestral river channels geology maps'],
    ['gold-map','Mapping gold districts','Where do the Alabama and Georgia gold belts meet under newer rocks?', 'Alabama Georgia geological survey Appalachian gold belt Piedmont geologic map']
  ]],
  ['Ancient worlds', 'Start with an artifact, excavation or translated passage. Separate the original object, reconstruction and modern interpretation.', [
    ['ur','Sumerians and sound','Why is a tiny lyre hidden on a lyre from Ur?', 'Penn Museum Ur Great Lyre bull head shell plaque animals musical instruments'],
    ['anunnaki','Anunnaki and ancient aliens','Which parts of the alien story appear in translated tablets, and which were added later?', 'Anunnaki Anunna Mesopotamian deities ORACC Sumerian texts translations ancient astronaut claims'],
    ['experiments','Ancient scientific experiments','How would you measure a planet using only shadows and distance?', 'Eratosthenes earth circumference shadows Alexandria history original evidence reconstruction'],
    ['inventions','Ancient inventions','What did the missing gears of the Antikythera mechanism predict?', 'Antikythera mechanism imaging gear reconstruction eclipse predictions museum'],
    ['war','The Art of War','Can two English translations turn the same line into opposite business advice?', 'Sun Tzu Art of War compare translations historical text business interpretation']
  ]],
  ['Science & invention', 'Compare a demonstration with its controls, measurements and stage of development. Distinguish a proposal from a tested result.', [
    ['eels','Robotics beyond Earth','Why test a robot inspired by a moon of Saturn inside a Canadian glacier?', 'JPL EELS Enceladus robot Athabasca glacier field test force control'],
    ['ai','AI and software','Can an AI rediscover a physical law from a video it has never seen?', 'symbolic regression discovery physics laws video machine learning held out experiment'],
    ['space','Our solar system and others','Which kinds of planets go missing when we count other solar systems?', 'NASA exoplanet detection bias transits radial velocity inclination solar system'],
    ['labs','New discoveries and experiments','What have scientists found by going back through discarded observations?', 'serendipitous scientific discovery anomalies reanalysis archival data discovery'],
    ['howto','How-to videos','How can you measure a room’s echo with one clap and a phone?', 'university acoustic reverberation time clapping impulse response room measurement'],
    ['genetics','Genetics and perception','Why can two people looking at the same color disagree?', 'human color vision differences cone photopigment genetics color matching experiment']
  ]],
  ['Energy & materials', 'Follow the energy and material inputs all the way through the system. Include waste, uncertainty and the scale of any pilot.', [
    ['thermal','Thermodynamics','When does a heat pump move more heat than the electricity it consumes?', 'heat pump coefficient performance energy balance thermodynamics cold climate field study'],
    ['green','Green and sustainable energy','Can yesterday’s coal mines help heat a city?', 'mine water geothermal district heating pilot measured energy Gateshead'],
    ['motion','Infinite energy machines','Where does a seemingly perpetual clock get its power?', 'museum atmospheric clock temperature change energy source perpetual motion test'],
    ['recycling','Recycling','Which part of an old wind turbine is hardest to reuse?', 'wind turbine blade recycling composites life cycle pilot results'],
    ['coins','Coins, rocks and minerals','Can a coin reveal where its metal was mined?', 'archaeometry metal sources silver coins lead isotope limitations provenance']
  ]],
  ['Sound & consciousness', 'Use original audio and diagrams. Compare personal reports with blind comparisons or controlled studies and label the limits of each.', [
    ['bass','Bassforge and bass music','Could your head detect a bass line your ears missed?', 'live concert very low frequency bass dancing motion capture Cameron McMaster'],
    ['monroe','Robert Monroe and binaural beats','What can a listening experiment test about Monroe’s reported experiences?', 'Robert Monroe Hemi Sync binaural beat controlled listening studies review'],
    ['pulse','Isochronic frequencies','How does a pulse in a speaker differ from a beat created between the ears?', 'isochronic tones binaural beats auditory perception amplitude modulation evidence'],
    ['nidra','Meditation and yoga nidra','Can someone follow a spoken instruction while appearing asleep?', 'yoga nidra sleep EEG auditory response meditation controlled study'],
    ['monks','Yogis and monks','What changes when long-term meditators enter a research lab?', 'monks yogis meditation physiology laboratory studies controls limitations']
  ]],
  ['Patterns & paradoxes', 'Make the prediction before counting. Test a competing explanation, look for misses, and trace famous quotes to their earliest records.', [
    ['fibonacci','Fibonacci sequence','Where do sunflower spirals break the Fibonacci pattern?', 'sunflower citizen science non Fibonacci spirals phyllotaxis Manchester'],
    ['geometry','Sacred geometry in nature and art','When does a pattern come from a craftsman, physics or the eye of the beholder?', 'museum geometric design Islamic tiling symmetry crystals mathematical patterns'],
    ['tesla','Tesla and 3, 6, 9','How far back can we trace the phrase credited to Nikola Tesla?', 'Nikola Tesla 3 6 9 quotation attribution archive writings original source'],
    ['paradox','Paradoxes and conundrums','How can every subgroup improve while the overall result gets worse?', 'Simpson paradox data example statistics aggregation'],
    ['coincidence','Coincidence and psychology','How many near-misses did it take to make one perfect coincidence?', 'psychology coincidence probability multiple comparisons pattern perception'],
    ['anomaly','Anomalies and pseudoscience','Could a laboratory’s most mysterious signal be coming from its own kitchen?', 'Parkes radio telescope perytons microwave interference discovery paper']
  ]],
  ['Myth, faith & mysteries', 'Tell the story with warmth and curiosity. Identify the tradition, witness account or belief. Test physical claims separately and use respectful humor.', [
    ['giants','Giants and the Nephilim','How did one difficult word become a whole family of giant legends?', 'Nephilim Genesis Numbers translation history Septuagint giants scholarship'],
    ['faith','Religion with humor','How many animals would an ancient artist fit in one ark scene?', 'museum Noah ark medieval manuscript animals art history iconography'],
    ['bigfoot','Sasquatch and cryptids','What happens when a lab tests a hair sample attributed to Bigfoot?', 'anomalous primate hair DNA study Sasquatch cryptid samples results critiques'],
    ['abilities','Supernatural abilities and beings','How could two witnesses agree on a figure that neither can identify?', 'psychology sensed presence sleep paralysis folklore cross cultural accounts'],
    ['astrology','Astrological anomalies','Why do astrologers and astronomers draw different boundaries in the same sky?', 'zodiac precession tropical sidereal astrology IAU constellation boundaries astronomy']
  ]],
  ['Mind, medicine & history', 'General audiences only. Use original cartoon objects to tell history, verify against authoritative sources and leave out dosing, instructions and treatment advice.', [
    ['drug-history','Drug history in cartoons','What would an old apothecary bottle remember about the history of aspirin?', 'history of aspirin archive museum salicylates historical patents'],
    ['pharmacology','Pharmacology and pharmacodynamics','Why can two molecules fit the same receptor and have different effects?', 'pharmacodynamics receptor agonist antagonist pharmacology education review'],
    ['psych','Psychology of memory','Why do witnesses sometimes remember a different event after one question?', 'eyewitness memory misinformation question wording psychology replication study']
  ]],
  ['Power & public records', 'Use public records, dates and independent reporting. Distinguish findings, allegations and mentions. Protect victims and minors. Keep coverage nonpartisan and general-audience.', [
    ['powers','Military powers and industry','Why do two rankings of the same countries’ defense budgets disagree?', 'SIPRI military expenditure purchasing power exchange rate methodology'],
    ['private','Private contractors and government','Which public services quietly changed hands over a generation?', 'GAO federal public services private contractors procurement performance evaluation'],
    ['conspiracy','Conspiracy theories','Which part of a viral theory first appeared after the document was released?', 'archival provenance conspiracy narratives primary documents chronology reporting'],
    ['epstein','Jeffrey Epstein and Ghislaine Maxwell','What is the difference between an exhibit, a court finding and a name in a document?', 'court opinions United States v Maxwell appellate decision evidence Epstein public record'],
    ['crypto','Crypto and technology','Who preserves a digital object after the company behind it disappears?', 'link rot metadata digital preservation NFT study archival web']
  ]],
  ['Podcasts, film & music', 'Use shows as leads for original reporting. Check claims against their sources. Use original examples and sound, with no copied scripts, clips or impersonations.', [
    ['ninjas','Ninjas Are Butterflies','What happens when we trace one uncanny podcast story to its oldest surviving version?', 'Ninjas Are Butterflies podcast folklore mysteries episode show notes'],
    ['doac','DOAC · The Diary of a CEO','Did the study behind a viral guest claim actually ask the same question?', 'The Diary Of A CEO podcast guest psychology research show notes original study'],
    ['tv','TV shows and psychology','Why might the cliffhanger keep working on the second watch?', 'psychology suspense repeated viewing television cliffhanger experiment'],
    ['movies','Movies and physics','Which film sound effects change what we think we saw?', 'film sound design perception audiovisual illusion research experiment'],
    ['music','Music and perception','How can a bass note sound present when it is missing from the mix?', 'missing fundamental auditory perception music psychoacoustics demonstration']
  ]]
];

export const TOPICS: Topic[] = series.flatMap(([group, approach, items]) =>
  items.map(([id, label, pitch, query]) => ({ id, group, label, pitch, query, approach })));

const gold = TOPICS.filter(topic => topic.group === series[0][0]);
const others = TOPICS.filter(topic => topic.group !== series[0][0]);
// Interleave groups rather than spending several consecutive passes in one subject.
const rotation = Array.from({ length: Math.max(...series.map(([, , rows]) => rows.length)) }, (_, i) =>
  series.slice(1).flatMap(([group]) => others.filter(t => t.group === group).slice(i, i + 1))).flat();

export const FRONTIERS = [
  'unexpected result new measurements changed scientific explanation',
  'lost archive rediscovered invention new archaeological evidence',
  'emerging art technique unexpected use of industrial materials',
  'unexpected finding animal perception engineering biomimicry research',
  'small town experiment new invention local reporting overlooked technology',
  'new museum digitized collection revealed unexpected history',
  'new evidence contradicts prior study independent replication',
  'unexpected connection music science architecture field research'
];
export function focusFor(index: number): Topic {
  const cycle = Number.isSafeInteger(index) && index >= 0 ? index : 0;
  // One dedicated gold search in ten. The other nine visit the entire catalog.
  if (cycle % 10 === 0) return gold[Math.floor(cycle / 10) % gold.length];
  return rotation[(cycle - 1 - Math.floor(cycle / 10)) % rotation.length];
}

export function discoveryPlan(index: number, custom = '') {
  const focus = focusFor(index);
  const outside = FRONTIERS[index % FRONTIERS.length];
  const profile = [focus.label, focus.pitch, focus.approach,
    'Treat these as leads. Seek an independent alternative explanation or a surprising connection outside the topic list. Label belief, folklore and speculation. Use primary records for allegations. No health advice or graphic coverage.',
    custom.trim()].filter(Boolean).join(' ');
  return { focus, profile, outside };
}

// Starting points for a human reader. The automatic evidence checks do not
// give these links a free pass. Every factual scene still needs support.
export const READING: Record<string, Array<[string, string]>> = {
  'gold-alabama': [
    ['USGS · Alabama gold districts, p. 6', 'https://pubs.usgs.gov/pp/0610/report.pdf#page=12'],
    ['USGS · Geological map', 'https://pubs.usgs.gov/pp/0213/plate-50.pdf']
  ],
  'gold-helena': [
    ['Montana Historical Society · Last Chance Gulch', 'https://mhs.mt.gov/_docs/All-NR-Sign-Texts-April-2019.pdf#page=269'],
    ['Library of Congress · Helena in 1883', 'https://www.loc.gov/item/75694670/']
  ],
  'gold-circuits': [
    ['EPA · Metals recovered from electronics', 'https://www.epa.gov/recycle/electronics-donation-and-recycling'],
    ['Royal Mint · Circuit board recycling', 'https://www.royalmint.com/aboutus/press-centre/new-factory-extracting-gold-from-e-waste-unveiled-by-the-royal-mint']
  ],
  ur: [
    ['Penn Museum · Original shell plaque', 'https://collections.penn.museum/collections/object/4466'],
    ['Penn Museum · Reconstructed lyre', 'https://collections.penn.museum/collections/object/42298']
  ],
  bass: [
    ['Cameron et al. · The live concert experiment', 'https://trainorlab.mcmaster.ca/publications/pdfs/2022_Cameron.pdf'],
    ['The Guardian · Interview with the researchers', 'https://www.theguardian.com/science/2022/nov/07/bass-instinct-low-notes-really-do-get-people-dancing-research-finds']
  ],
  eels: [
    ['NASA JPL · The EELS project', 'https://www.jpl.nasa.gov/robotics-at-jpl/eels/'],
    ['Field study · Athabasca Glacier', 'https://robotics.jpl.nasa.gov/media/documents/IEEE_EELS_Athabasca.pdf']
  ]
};
