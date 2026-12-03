// Coach playbook cards, v2 text (the single source). Owner: Michael.
//
// 30 short small-business cards written from scratch for SRCA's field
// agents. Nothing here is copied from another curriculum or project.
// Layout of each text column: public/field/js/card-format.js. Keep the
// English labels ("You'll see:", "Ask first:", "Say:", "Check:", "Local
// example:", "Needs:", "Do it together now:", "They commit to:", "Next visit,
// check:", "Next card:") in BOTH languages; the phone lays the card out by
// them.
//
// English is the working text. Every Pijin text is a DRAFT: its title ends
// with "(DRAFT, needs SRCA review.)" until SRCA staff approve it on
// /admin/playbook.
//
// After editing, rebuild the two SQL files and commit all three:
//   node db/seed/build-playbook-sql.js
// (a test fails if the SQL files are out of date).

const DRAFT = ' (DRAFT, needs SRCA review.)';
// "Local example" is for a real story from an SRCA visit. Until staff add
// one, this placeholder is stored and the phone hides the block.
const EXAMPLE = 'Local example: [add one from a real SRCA visit]';

const signs = (see, ask) => [`You'll see: ${see}`, 'Ask first:', ...ask].join('\n');
const say = (s, check) => [`Say: ${s}`, `Check: ${check}`, EXAMPLE].join('\n');
const exercise = (needs, steps, commit, nextCheck, nextCard) => [
  `Needs: ${needs.join(', ')}`,
  'Do it together now:',
  ...steps.map((s, i) => `${i + 1}. ${s}`),
  `They commit to: ${commit}`,
  `Next visit, check: ${nextCheck}`,
  `Next card: ${nextCard}`,
].join('\n');

// One card: code, topic, sort order, then the text in each language as
// [title, signs, say, exercise].
const card = (code, topic, sort, en, pis) => ({
  code, topic, sort,
  texts: {
    en: { title: en[0], problem_signs: en[1], what_to_say: en[2], exercise: en[3] },
    pis: { title: pis[0] + DRAFT, problem_signs: pis[1], what_to_say: pis[2], exercise: pis[3] },
  },
});

const CARDS = [
  // ---------------------------------------------------------------- pricing
  card('PB-PRC-01', 'pricing', 1, [
    'Price that covers every cost',
    signs('The owner sells a lot but there is never money left over. The price is a guess or copied from the next stall.', [
      'How did you choose this price?',
      'What does it cost you to make one batch?',
      'Is any money left after you restock?']),
    say('Let\'s add up everything it costs to make one item, not just the main ingredient. Fuel, transport, packaging and your time are costs too.',
      'Ask the owner to say in their own words why the price must be more than the cost of one item.'),
    exercise(['notebook', 'pen', 'calculator or phone'], [
      'Pick the product they sell most.',
      'List every cost for one batch, including fuel, transport and packaging.',
      'Add the costs up and divide by the number of items the batch makes.',
      'Compare the cost of one item with today\'s price.'],
    'Work out the cost of one item for one more product before the next visit',
    'Ask to see the cost list for the second product',
    'PB-PRC-02'),
  ], [
    'Praes wea kavarem evri kost',
    signs('Hem selem plande bat no eni mani stap. Praes hem ges nomoa o hem kopi from nara stoa.', [
      'Hao nao iu pikim disfala praes?',
      'Hamas nao hem kost fo mekem wanfala batch?',
      'Eni mani stap afta iu baem moa stok?']),
    say('Iumi ademap evri kost fo mekem wanfala samting, no mein samting nomoa. Fuel, trak, pepa fo rapem an taem blong iu tu hem kost.',
      'Askem ona fo talem long toktok blong hem seleva waetem praes mas winim kost blong wanfala samting.'),
    exercise(['buk', 'pen', 'kalkuleta o fon'], [
      'Pikim samting wea hem selem moa.',
      'Raetem evri kost fo wanfala batch, wetem fuel, trak an pepa.',
      'Ademap kost an divaedem long hamas samting batch hem mekem.',
      'Komperem kost blong wanfala samting wetem praes distaem.'],
    'Kaontem kost blong wanfala samting fo nara samting moa bifoa nekis visit',
    'Askem fo lukim kost list fo mek-tu samting',
    'PB-PRC-02'),
  ]),
  card('PB-PRC-02', 'pricing', 2, [
    'Adding something for the business',
    signs('The price is the same as the cost, so each sale only pays back what was spent. Nothing is left to grow or to pay the owner.', [
      'When you sell one item, how much of the money is yours to keep?',
      'Where does the money come from to buy more stock?']),
    say('Your price needs to be the cost plus a margin. The margin pays you and lets the business buy more next time.',
      'Ask the owner to show you which part of the price is the margin.'),
    exercise(['the cost of one item', 'pen', 'calculator or phone'], [
      'Take the cost of one item from the last card.',
      'Work out the price with a margin of one fifth (cost x 1.2).',
      'Work out the price with a margin of one third (cost x 1.33).',
      'Talk about which price customers would still pay.'],
    'Try the new price on one product for two weeks',
    'Ask how many sold at the new price and whether customers complained',
    'PB-PRC-04'),
  ], [
    'Ademap samting fo bisnis',
    signs('Praes hem semsem olsem kost, so evri sel hem pem bak nomoa wanem hem spendem. No eni mani stap fo groem bisnis o pem ona.', [
      'Taem iu selem wanfala samting, hamas mani nao hem blong iu?',
      'Mani fo baem moa stok hem kam from wea?']),
    say('Praes hem mas kost plas lelebet moa. Datwan nao pem iu an helpem bisnis fo baem moa.',
      'Askem ona fo soem wanem pat long praes nao hem ekstra blong bisnis.'),
    exercise(['kost blong wanfala samting', 'pen', 'kalkuleta o fon'], [
      'Tekem kost blong wanfala samting from las kad.',
      'Wakem praes wetem kost x 1.2.',
      'Wakem praes wetem kost x 1.33.',
      'Storim wanem praes nao kastama bae pem yet.'],
    'Traem niu praes long wanfala samting fo tufala wik',
    'Askem hamas hem sel long niu praes an sapos kastama komplen',
    'PB-PRC-04'),
  ]),
  card('PB-PRC-03', 'pricing', 3, [
    'Checking what others charge',
    signs('Customers walk past to the next stall. The owner does not know what other sellers charge for the same thing.', [
      'Who else sells this near here?',
      'Why do you think customers choose them?']),
    say('Before changing a price, let\'s find out what others charge and why customers choose them. Cheaper is not the only reason people buy.',
      'Ask the owner to name one thing, other than price, that makes customers choose a seller.'),
    exercise(['notebook', 'pen'], [
      'Choose one product to compare.',
      'Agree three sellers of the same product to visit.',
      'Make a table: seller, price, size, quality.',
      'Fill in the owner\'s own row now.'],
    'Visit the three sellers and fill in the table',
    'Look at the table together and decide whether to change price, size or quality',
    'PB-CUS-01'),
  ], [
    'Lukim praes blong nara pipol',
    signs('Kastama wakabaot go long nara stoa. Ona no save wanem praes nara pipol tekem fo semsem samting.', [
      'Hu nao selem disfala samting kolsap long hia?',
      'Waetem iu ting kastama go long olketa?']),
    say('Bifoa iu jenisim praes, iumi faendaot wanem praes nara pipol tekem an waetem kastama go long olketa. Pipol no baem from praes nomoa.',
      'Askem ona fo talem wanfala samting, no praes, wea mekem kastama pikim wanfala seller.'),
    exercise(['buk', 'pen'], [
      'Pikim wanfala samting fo komperem.',
      'Agri long trifala seller fo go lukim.',
      'Mekem tebol: seller, praes, saes, kwaliti.',
      'Fulumap laen blong ona distaem.'],
    'Go lukim trifala seller an fulumap tebol',
    'Lukim tebol tugeta an disaedem sapos fo jenisim praes, saes o kwaliti',
    'PB-CUS-01'),
  ]),
  card('PB-PRC-04', 'pricing', 4, [
    'When your costs go up',
    signs('Flour, fuel or shipping went up, but the price stayed the same. Profit has quietly disappeared.', [
      'What did you pay for your main supply last month, and now?',
      'When did you last change your price?']),
    say('When your costs change, your price may need to change too. A small, explained increase is better than losing money on every sale.',
      'Ask the owner to say the one sentence they will use to explain the new price.'),
    exercise(['old cost list', 'pen', 'calculator or phone'], [
      'Redo the cost of one item with today\'s costs.',
      'Check whether the price still covers the cost plus a margin.',
      'If not, choose a new price.',
      'Write one short sentence to explain it to customers.'],
    'Put the new price in place and tell regular customers why',
    'Ask how customers reacted and compare one week of sales with before',
    'PB-PRC-03'),
  ], [
    'Taem kost hem go ap',
    signs('Flaoa, fuel o sip hem go ap, bat praes hem stap semsem. Profit hem lus kwaet nomoa.', [
      'Hamas nao iu pem fo mein samting long las mans, an distaem?',
      'Wanem taem nao iu jenisim praes las taem?']),
    say('Taem kost hem jenis, praes tu maet nid fo jenis. Smol jenis wea iu eksplenem hem beta winim fo lusim mani long evri sel.',
      'Askem ona fo talem wanfala toktok wea hem bae iusim fo eksplenem niu praes.'),
    exercise(['olo kost list', 'pen', 'kalkuleta o fon'], [
      'Kaontem moa kost blong wanfala samting wetem kost distaem.',
      'Lukim sapos praes hem kavarem kost an ekstra blong bisnis.',
      'Sapos nomoa, pikim niu praes.',
      'Raetem wanfala sot toktok fo eksplenem long kastama.'],
    'Iusim niu praes an talem olketa kastama waetem',
    'Askem hao kastama tingting an komperem wanfala wik sel wetem bifoa',
    'PB-PRC-03'),
  ]),

  // -------------------------------------------------------------- cash flow
  card('PB-CSH-01', 'cash_flow', 5, [
    'Keep business and family money apart',
    signs('The cash box pays for school fees, food and church gifts. The owner cannot tell whether the business is making money.', [
      'Where do you keep the money from sales?',
      'What did that money pay for last week?']),
    say('Let\'s keep the business money in its own place, and pay the family a fixed amount from it each week. Then you can see what the business really earns.',
      'Ask the owner which tin a school fee should come from, and why.'),
    exercise(['two tins or bags', 'marker pen'], [
      'Label one tin "Business" and one "Family".',
      'Put today\'s sales money in the business tin.',
      'Agree a weekly amount the business pays the family.',
      'Agree the day of the week the family amount moves across.'],
    'Use the two tins every day until the next visit',
    'Ask how the week went and whether the family amount was enough',
    'PB-REC-03'),
  ], [
    'Seperetim mani blong bisnis an famili',
    signs('Mani boks hem pem skul fi, kaikai an sios. Ona no save sapos bisnis hem mekem mani.', [
      'Wea nao iu kipim mani from sel?',
      'Datfala mani hem pem wanem samting long las wik?']),
    say('Iumi putum mani blong bisnis long ples blong hem seleva, an pem famili wanfala semsem mani evri wik. Then iu save lukim wanem bisnis hem rili mekem.',
      'Askem ona skul fi hem mas kam from wanem tin, an waetem.'),
    exercise(['tufala tin o bag', 'mak pen'], [
      'Raetem "Bisnis" long wanfala tin an "Famili" long nara wan.',
      'Putum mani from sel tude long tin blong bisnis.',
      'Agri long hamas bisnis bae pem famili evri wik.',
      'Agri long wanem dei long wik mani blong famili hem muv.'],
    'Iusim tufala tin evri dei kasem nekis visit',
    'Askem hao wik hem go an sapos mani blong famili hem inaf',
    'PB-REC-03'),
  ]),
  card('PB-CSH-02', 'cash_flow', 6, [
    'Getting ready for quiet months',
    signs('Sales drop in school holidays or the wet season and the business runs out of cash to restock.', [
      'Which months were slow last year?',
      'What happened to the business in those months?']),
    say('Quiet months come every year. If we put a little aside in good weeks, the business can keep going in slow ones.',
      'Ask the owner to name the next slow month and how much they will have put aside by then.'),
    exercise(['notebook', 'pen', 'a separate tin or account'], [
      'Write down last year\'s slow months.',
      'Count the weeks between now and the next slow month.',
      'Choose a small amount to put aside every good week.',
      'Agree where that money is kept.'],
    'Put the agreed amount aside every good week',
    'Count the quiet-month savings together',
    'PB-SAV-01'),
  ], [
    'Redi fo olketa slou mans',
    signs('Sel hem daon long skul holide o ren taem, an bisnis no garem mani fo baem moa stok.', [
      'Wanem mans nao hem slou long las yia?',
      'Wanem nao hem kasem bisnis long olketa mans ia?']),
    say('Slou mans hem kam evri yia. Sapos iumi putum lelebet mani long gud wik, bisnis save go yet long slou taem.',
      'Askem ona fo talem nekis slou mans an hamas mani bae hem putum saet kasem datfala taem.'),
    exercise(['buk', 'pen', 'nara tin o akaon'], [
      'Raetem olketa slou mans long las yia.',
      'Kaontem hamas wik kasem nekis slou mans.',
      'Pikim smol mani fo putum saet evri gud wik.',
      'Agri long wea nao fo kipim datfala mani.'],
    'Putum saet mani wea iu agri long hem evri gud wik',
    'Kaontem tugeta mani fo slou mans',
    'PB-SAV-01'),
  ]),
  card('PB-CSH-03', 'cash_flow', 7, [
    'Paying suppliers on time',
    signs('A supplier has stopped giving credit, or the owner is always surprised by what is due.', [
      'Who do you owe money to right now?',
      'When is the next payment due?']),
    say('Paying on time keeps suppliers friendly and prices good. Let\'s list what you owe and when.',
      'Ask the owner which payment comes next and where the money for it will come from.'),
    exercise(['notebook', 'pen'], [
      'List each supplier the business owes.',
      'Write how much and the due date next to each.',
      'Circle the next three payments.',
      'Put that list where the owner sees it every day.'],
    'Pay the next payment on or before its due date',
    'Look at the list together and tick what was paid on time',
    'PB-CSH-04'),
  ], [
    'Pem saplaea long taem',
    signs('Saplaea no laek givim kredit moa, o ona no save wanem taem fo pem.', [
      'Iu kaon long hu nao distaem?',
      'Wanem taem nao nekis pemen hem kam?']),
    say('Pem long taem hem mekem saplaea hapi an praes gud. Iumi raetem wanem iu kaon an wanem taem.',
      'Askem ona wanem pemen nao hem kam nekis an mani fo hem bae kam from wea.'),
    exercise(['buk', 'pen'], [
      'Raetem evri saplaea wea bisnis kaon long olketa.',
      'Raetem hamas an wanem dei nekis long evriwan.',
      'Makem trifala nekis pemen.',
      'Putum list long ples wea ona lukim evri dei.'],
    'Pem nekis pemen long taem o bifoa',
    'Lukim list tugeta an tikim wanem hem pem long taem',
    'PB-CSH-04'),
  ]),
  card('PB-CSH-04', 'cash_flow', 8, [
    'Selling on credit',
    signs('Many customers owe money and the owner is short of cash. Nobody wrote down who owes what.', [
      'How many customers owe you money now?',
      'How do you remember who owes what?']),
    say('Credit can bring customers, but only if it comes back. Let\'s set a limit and write every credit sale down.',
      'Ask the owner to tell you the most the business can have out on credit at once.'),
    exercise(['notebook', 'pen'], [
      'Start a credit page: date, name, what was taken, amount, pay-back date.',
      'Write in every credit the owner can remember now.',
      'Add up the total owed.',
      'Agree the most the business can have out on credit at once.'],
    'Write down every credit sale and stop at the agreed limit',
    'Look at the credit page and add up what came back',
    'PB-REC-01'),
  ], [
    'Selem long kredit',
    signs('Plande kastama kaon mani an bisnis sot long mani. No eniwan raetem hu nao kaon.', [
      'Hamas kastama nao kaon long iu distaem?',
      'Hao nao iu tingim hu nao kaon?']),
    say('Kredit save helpem kastama, bat sapos mani hem kam bak nomoa. Iumi setem limit an raetem evri kredit sel.',
      'Askem ona fo talem hamas nao bisnis save givim long kredit long semsem taem.'),
    exercise(['buk', 'pen'], [
      'Statim kredit pej: dei, nem, wanem hem tekem, hamas, dei fo pem bak.',
      'Raetem evri kredit wea ona tingim distaem.',
      'Ademap evri mani wea pipol kaon.',
      'Agri long hamas nao bisnis save givim long kredit.'],
    'Raetem evri kredit sel an stop long limit',
    'Lukim kredit pej an ademap mani wea hem kam bak',
    'PB-REC-01'),
  ]),

  // ---------------------------------------------------------------- records
  card('PB-REC-01', 'records', 9, [
    'Write down every sale',
    signs('The owner cannot say how much they sold last week. Records are kept in their head.', [
      'How much did you sell yesterday?',
      'Which day of the week is your best?']),
    say('If we write down every sale, we can see the best days, the best products, and whether money goes missing.',
      'Ask the owner what they would learn from one week of sales notes.'),
    exercise(['notebook', 'pen'], [
      'Rule a page: date, item, amount.',
      'Write today\'s sales so far together.',
      'Show how to add up the day before going home.'],
    'Write every sale for seven days and add up each day',
    'Look at the week\'s pages and find the best day and the best product',
    'PB-REC-02'),
  ], [
    'Raetem evri sel',
    signs('Ona no save hamas hem selem las wik. Evri samting stap long hed nomoa.', [
      'Hamas nao iu selem long yestade?',
      'Wanem dei long wik nao hem gud winim?']),
    say('Sapos iumi raetem evri sel, iumi save lukim gud dei, gud samting, an sapos mani hem lus.',
      'Askem ona wanem nao hem bae lanem from wanfala wik sel buk.'),
    exercise(['buk', 'pen'], [
      'Mekem laen long pej: dei, samting, hamas.',
      'Raetem sel tude tugeta.',
      'Soem hao fo ademap dei bifoa go hom.'],
    'Raetem evri sel fo sevenfala dei an ademap evri dei',
    'Lukim pej blong wik an faendem gud dei an gud samting',
    'PB-REC-02'),
  ]),
  card('PB-REC-02', 'records', 10, [
    'Write down every cost',
    signs('Money goes out for small things all day and nobody knows where it went.', [
      'What did the business spend money on yesterday?',
      'Do you keep receipts?']),
    say('Small costs add up. Let\'s keep every receipt and write down the ones without receipts.',
      'Ask the owner to name three small costs they usually forget.'),
    exercise(['envelope or bag for receipts', 'notebook', 'pen'], [
      'Label an envelope "Receipts".',
      'Rule a cost page: date, what, amount.',
      'Write yesterday\'s costs together, with or without receipts.'],
    'Copy each day\'s costs into the notebook every evening',
    'Add up a week of costs and compare with a week of sales',
    'PB-REC-04'),
  ], [
    'Raetem evri kost',
    signs('Mani go aot fo smol samting evri dei an no eniwan save wea nao hem go.', [
      'Bisnis hem spendem mani long wanem samting yestade?',
      'Iu kipim risit?']),
    say('Smol kost hem ademap. Iumi kipim evri risit an raetem olketa wea no garem risit.',
      'Askem ona fo talem trifala smol kost wea hem save fogetem.'),
    exercise(['envelop o bag fo risit', 'buk', 'pen'], [
      'Raetem "Risit" long envelop.',
      'Mekem kost pej: dei, wanem, hamas.',
      'Raetem kost blong yestade tugeta, wetem risit o nomoa.'],
    'Raetem kost blong evri dei long buk evri ivining',
    'Ademap wanfala wik kost an komperem wetem wanfala wik sel',
    'PB-REC-04'),
  ]),
  card('PB-REC-03', 'records', 11, [
    'Count the cash every day',
    signs('The cash in the tin never matches what the owner expects.', [
      'How much cash was in the tin this morning?',
      'Who else takes money from the tin?']),
    say('Counting at the start and end of each day shows quickly if something is wrong.',
      'Ask the owner how they would know if money went missing today.'),
    exercise(['notebook', 'pen', 'the cash tin'], [
      'Count the cash in the tin together now.',
      'Write the number with today\'s date.',
      'Agree the closing count at the end of each day.'],
    'Count and write down the cash at opening and closing every day',
    'Compare the counts with the sales and cost pages for one week',
    'PB-REC-01'),
  ], [
    'Kaontem mani evri dei',
    signs('Mani long tin no semsem wetem wanem ona tingim.', [
      'Hamas mani nao stap long tin long morning?',
      'Hu moa nao tekem mani from tin?']),
    say('Kaontem long stat an long en blong dei hem soem kuiktaem sapos samting hem rong.',
      'Askem ona hao nao hem bae save sapos mani hem lus tude.'),
    exercise(['buk', 'pen', 'mani tin'], [
      'Kaontem mani long tin tugeta distaem.',
      'Raetem namba wetem dei blong tude.',
      'Agri fo kaontem moa long en blong evri dei.'],
    'Kaontem an raetem mani taem iu open an taem iu sat evri dei',
    'Komperem kaon wetem sel an kost pej fo wanfala wik',
    'PB-REC-01'),
  ]),
  card('PB-REC-04', 'records', 12, [
    'Reading your month',
    signs('The owner works hard but does not know if the month made a profit.', [
      'Did last month make money? How do you know?',
      'Is this month better or worse?']),
    say('At the end of each month, sales minus all costs tells us if the business made money.',
      'Ask the owner to explain the answer in one sentence: profit or loss, and roughly how much.'),
    exercise(['the month\'s sales and cost pages', 'calculator or phone', 'pen'], [
      'Add up the month\'s sales.',
      'Add up stock, wages and other costs.',
      'Take costs away from sales.',
      'Compare with last month, if there is a record.'],
    'Do the same sum at the end of next month',
    'Compare the two months and talk about what changed',
    'PB-CSH-02'),
  ], [
    'Ridim mans blong iu',
    signs('Ona waka hard bat no save sapos mans hem garem profit.', [
      'Las mans hem mekem mani? Hao nao iu save?',
      'Dis mans hem beta o nogud winim?']),
    say('Long en blong evri mans, sel minus evri kost hem talem iumi sapos bisnis hem mekem mani.',
      'Askem ona fo eksplenem ansa long wanfala toktok: profit o lus, an klosap hamas.'),
    exercise(['sel an kost pej blong mans', 'kalkuleta o fon', 'pen'], [
      'Ademap sel blong mans.',
      'Ademap stok, wages an nara kost.',
      'Tekemaot kost from sel.',
      'Komperem wetem las mans, sapos iu garem rekod.'],
    'Duim semsem kaon long en blong nekis mans',
    'Komperem tufala mans an storim wanem nao hem jenis',
    'PB-CSH-02'),
  ]),

  // ------------------------------------------------------------------ stock
  card('PB-STK-01', 'stock', 13, [
    'Buying the right amount',
    signs('Stock runs out on busy days, or goes stale and has to be thrown away.', [
      'What ran out last week?',
      'What did you have to throw away?']),
    say('Let\'s use what you sold before to decide how much to buy, instead of guessing.',
      'Ask the owner how much of their top item they will buy next time, and why.'),
    exercise(['sales notes for two weeks', 'pen'], [
      'Pick the three items that sell most.',
      'From the sales notes, write how many of each sold per week.',
      'Agree an order close to that number for each.'],
    'Buy close to the weekly number for the next order',
    'Ask what ran out and what was left over',
    'PB-STK-03'),
  ], [
    'Baem stret namba',
    signs('Stok hem finis long bisi dei, o hem rotten an iu torowem.', [
      'Wanem nao hem finis long las wik?',
      'Wanem nao iu torowem?']),
    say('Iumi iusim wanem iu selem bifoa fo disaedem hamas fo baem, no gesem.',
      'Askem ona hamas blong mein samting bae hem baem nekis taem, an waetem.'),
    exercise(['sel buk fo tufala wik', 'pen'], [
      'Pikim trifala samting wea sel moa.',
      'Long sel buk, raetem hamas sel evri wik fo evriwan.',
      'Agri long oda klosap long datfala namba.'],
    'Baem klosap long namba blong wik fo nekis oda',
    'Askem wanem nao hem finis an wanem nao hem stap yet',
    'PB-STK-03'),
  ]),
  card('PB-STK-02', 'stock', 14, [
    'Keeping stock safe and dry',
    signs('Rain, damp, rats or insects spoil stock, especially in the wet season.', [
      'What stock was spoiled in the last month?',
      'Where does the stock stay at night?']),
    say('Every spoiled item is money lost. A few simple changes can protect the stock.',
      'Ask the owner which fix they will do first, and when.'),
    exercise(['torch or phone light'], [
      'Walk around the storage place together.',
      'Find three risks: floor, roof, open bags, gaps for rats.',
      'Agree one cheap fix for each.'],
    'Do the first fix before the next visit',
    'Look at the storage place again and check the fix',
    'PB-STK-03'),
  ], [
    'Kipim stok sef an drae',
    signs('Ren, wet, rat o insekt spoelem stok, mekem long ren taem.', [
      'Wanem stok nao hem spoel long las mans?',
      'Wea nao stok hem stap long naet?']),
    say('Evri samting wea spoel hem mani lus. Samfala isi jenis save protektem stok.',
      'Askem ona wanem fiks nao hem bae duim fastaem, an wanem taem.'),
    exercise(['tos o laet long fon'], [
      'Wakabaot raon long ples fo stok tugeta.',
      'Faendem trifala problem: flo, ruf, bag wea open, hol fo rat.',
      'Agri long wanfala isi fiks fo evriwan.'],
    'Duim fes fiks bifoa nekis visit',
    'Lukim moa ples fo stok an sekem fiks',
    'PB-STK-03'),
  ]),
  card('PB-STK-03', 'stock', 15, [
    'Sell the oldest stock first',
    signs('Old stock sits at the back and goes bad while new stock sells from the front.', [
      'Which items on this shelf came in first?',
      'How do you know how old they are?']),
    say('Put new stock behind the old, so the oldest always sells first.',
      'Ask the owner to show you where the next delivery will go on the shelf.'),
    exercise(['marker pen or tape'], [
      'Rearrange one shelf together so the oldest items are at the front.',
      'Mark today\'s date on any new stock.',
      'Agree the rule: new stock always goes behind.'],
    'Date every new delivery and put it behind the old stock',
    'Look at the shelf and check the oldest dates are at the front',
    'PB-STK-01'),
  ], [
    'Selem olo stok fastaem',
    signs('Olo stok stap long baek an hem spoel taem niu stok sel long fored.', [
      'Wanem samting long disfala self nao hem kam fastaem?',
      'Hao nao iu save hao olo nao olketa?']),
    say('Putum niu stok bihaen long olo wan, so olo wan sel fastaem.',
      'Askem ona fo soem wea nao nekis stok bae go long self.'),
    exercise(['mak pen o tep'], [
      'Stretem wanfala self tugeta so olo samting stap long fored.',
      'Raetem dei tude long eni niu stok.',
      'Agri long rul: niu stok go bihaen olowe.'],
    'Raetem dei long evri niu stok an putum bihaen long olo wan',
    'Lukim self an sekem olo dei hem stap long fored',
    'PB-STK-01'),
  ]),
  card('PB-STK-04', 'stock', 16, [
    'Buying together to save',
    signs('Transport from town costs almost as much as the goods, and small orders get poor prices.', [
      'What does one trip to town cost you?',
      'Who else nearby buys the same things?']),
    say('Businesses near each other can share a trip or a bigger order and each pay less.',
      'Ask the owner to say how much they would save on one shared trip.'),
    exercise(['notebook', 'pen'], [
      'List nearby businesses that buy the same things.',
      'Pick one to talk to first.',
      'Work out the transport cost if it is split two or three ways.'],
    'Talk to one nearby business about a shared order',
    'Ask what they agreed and plan the first shared order',
    'PB-GRP-01'),
  ], [
    'Baem tugeta fo sevem mani',
    signs('Trak from taon hem kost klosap semsem olsem stok, an smol oda no garem gud praes.', [
      'Wanfala trip long taon hem kost hamas?',
      'Hu moa kolsap nao baem semsem samting?']),
    say('Olketa bisnis kolsap save serem trip o big oda an evriwan pem les.',
      'Askem ona hamas nao hem bae sevem long wanfala trip tugeta.'),
    exercise(['buk', 'pen'], [
      'Raetem olketa bisnis kolsap wea baem semsem samting.',
      'Pikim wanfala fo storim fastaem.',
      'Kaontem kost blong trak sapos tufala o trifala seraotem.'],
    'Storim wetem wanfala bisnis kolsap abaotem oda tugeta',
    'Askem wanem nao olketa agri an plenim fes oda tugeta',
    'PB-GRP-01'),
  ]),

  // -------------------------------------------------------------- customers
  card('PB-CUS-01', 'customers', 17, [
    'Ask customers what they want',
    signs('The owner makes what they like, not what sells. Some items never move.', [
      'Which items have been on the shelf longest?',
      'When did you last ask a customer what they wanted?']),
    say('Customers will tell us what they want if we ask. Their answers are free advice.',
      'Ask the owner which two questions they will ask customers.'),
    exercise(['notebook', 'pen'], [
      'Write two questions: "What do you buy here?" and "What do you wish we sold?"',
      'Practise asking them, with the agent as the customer.',
      'Rule a page for the answers.'],
    'Ask five customers the two questions this week and write the answers',
    'Read the answers together and pick one idea to try',
    'PB-CUS-03'),
  ], [
    'Askem kastama wanem olketa laekem',
    signs('Ona mekem wanem hem laekem, no wanem hem sel. Samfala samting no sel nomoa.', [
      'Wanem samting nao hem stap long self longtaem winim?',
      'Wanem taem nao iu askem kastama wanem olketa laekem?']),
    say('Kastama bae talem iumi wanem olketa laekem sapos iumi askem. Ansa blong olketa hem fri advaes.',
      'Askem ona wanem tufala kwestin nao hem bae askem kastama.'),
    exercise(['buk', 'pen'], [
      'Raetem tufala kwestin: "Wanem iu baem long hia?" an "Wanem iu laekem iumi fo selem?"',
      'Praktis fo askem, eijen hem kastama.',
      'Mekem pej fo ansa.'],
    'Askem faevfala kastama tufala kwestin long dis wik an raetem ansa',
    'Ridim ansa tugeta an pikim wanfala aedia fo traem',
    'PB-CUS-03'),
  ]),
  card('PB-CUS-02', 'customers', 18, [
    'Keep customers coming back',
    signs('Customers come once but do not return. Opening hours change from day to day.', [
      'Who are your regular customers?',
      'What time did you open each day last week?']),
    say('People return to places they can rely on: open when promised, the same quality, friendly service.',
      'Ask the owner which promise they will keep every day for a month.'),
    exercise(['card or board for a sign', 'marker pen'], [
      'Choose fixed opening hours the owner can really keep.',
      'Make a sign with the hours together.',
      'Agree where the sign goes so customers see it.'],
    'Keep the opening hours on the sign for one month',
    'Ask whether the hours were kept and whether regular customers grew',
    'PB-CUS-04'),
  ], [
    'Mekem kastama kam bak',
    signs('Kastama kam wantaem nomoa. Taem fo open hem jenis evri dei.', [
      'Hu nao olketa kastama wea kam olowe?',
      'Wanem taem nao iu open evri dei long las wik?']),
    say('Pipol kam bak long ples wea olketa save trastem: open long taem, semsem kwaliti, an fren.',
      'Askem ona wanem promis nao hem bae kipim evri dei fo wanfala mans.'),
    exercise(['kad o bod fo sain', 'mak pen'], [
      'Pikim taem fo open wea ona save kipim.',
      'Mekem sain wetem taem tugeta.',
      'Agri wea nao sain bae stap so kastama lukim.'],
    'Kipim taem fo open long sain fo wanfala mans',
    'Askem sapos hem kipim taem an sapos moa kastama kam bak',
    'PB-CUS-04'),
  ]),
  card('PB-CUS-03', 'customers', 19, [
    'Letting people know you\'re open',
    signs('Few people know the business exists or what it sells.', [
      'How did your last new customer hear about you?',
      'Where do people in this area get news?']),
    say('Simple ways can bring new customers: a clear sign, telling church and school groups, and asking happy customers to tell others.',
      'Ask the owner to read their short message out loud.'),
    exercise(['paper', 'pen'], [
      'Write one short message: what you sell, where, and when you are open.',
      'List three places to share it.',
      'Agree who will share it at each place.'],
    'Share the message in three places this week',
    'Ask how many new customers came and how they heard',
    'PB-CUS-02'),
  ], [
    'Talem pipol iu open',
    signs('Smol pipol nomoa save long bisnis an wanem hem selem.', [
      'Hao nao las niu kastama hem herem abaotem iu?',
      'Pipol long hia herem niu long wea?']),
    say('Isi samting save tekem kam niu kastama: gud sain, talem sios an skul grup, an askem hapi kastama fo talem nara pipol.',
      'Askem ona fo ridim sot toktok blong hem long bikfala voes.'),
    exercise(['pepa', 'pen'], [
      'Raetem wanfala sot toktok: wanem iu selem, wea, an wanem taem iu open.',
      'Raetem trifala ples fo serem.',
      'Agri hu nao bae serem long evri ples.'],
    'Serem toktok long trifala ples long dis wik',
    'Askem hamas niu kastama kam an hao olketa herem',
    'PB-CUS-02'),
  ]),
  card('PB-CUS-04', 'customers', 20, [
    'Handling a complaint',
    signs('A customer is unhappy and the owner argues or ignores it. Word spreads.', [
      'What was the last complaint you had?',
      'What did you say to the customer?']),
    say('A complaint handled well can win a loyal customer. Listen first, say sorry, then fix what you can.',
      'Ask the owner to say the three steps in order: listen, sorry, fix.'),
    exercise(['no materials'], [
      'Role-play a complaint: the agent is the customer.',
      'The owner practises listening without interrupting.',
      'The owner says sorry and offers one fix.',
      'Swap roles and do it again.'],
    'Use listen, sorry, fix with the next complaint',
    'Ask about the next complaint and how it went',
    'PB-CUS-01'),
  ], [
    'Hao fo deal wetem komplen',
    signs('Kastama no hapi an ona hem rao o no lisin. Pipol storim.', [
      'Wanem nao las komplen wea iu kasem?',
      'Wanem nao iu talem long kastama?']),
    say('Komplen wea iu deal gud wetem save mekem kastama stap wetem iu. Lisin fastaem, se sori, then fiksim wanem iu save.',
      'Askem ona fo talem trifala step: lisin, sori, fiks.'),
    exercise(['no eni samting'], [
      'Pleim komplen: eijen hem kastama.',
      'Ona praktis fo lisin an no katem toktok.',
      'Ona se sori an ofarem wanfala fiks.',
      'Jenisim an duim moa.'],
    'Iusim lisin, sori, fiks wetem nekis komplen',
    'Askem abaotem nekis komplen an hao hem go',
    'PB-CUS-01'),
  ]),

  // ---------------------------------------------------------------- savings
  card('PB-SAV-01', 'savings', 21, [
    'Saving a little every week',
    signs('There is no money for a broken tool, a big order or an emergency.', [
      'What would you do if your main tool broke tomorrow?',
      'Do you save anywhere now?']),
    say('A small amount saved every week adds up. A savings group or bank account keeps it safe from daily spending.',
      'Ask the owner to say the weekly amount and where it will be kept.'),
    exercise(['notebook', 'pen'], [
      'Agree one small weekly amount the business can really save.',
      'Decide where it is kept: savings group, bank or a locked tin.',
      'Start a savings page: date, amount, total.'],
    'Save the agreed amount every week and write it on the page',
    'Look at the savings page together and add up the total',
    'PB-SAV-02'),
  ], [
    'Sevem lelebet evri wik',
    signs('No eni mani fo brokin tul, big oda o emejensi.', [
      'Wanem nao bae iu duim sapos mein tul blong iu brek tumoro?',
      'Iu sevem mani long eni ples distaem?']),
    say('Smol mani wea iu sevem evri wik hem ademap. Seving grup o bank akaon hem kipim sef from spending evri dei.',
      'Askem ona fo talem hamas evri wik an wea nao bae hem kipim.'),
    exercise(['buk', 'pen'], [
      'Agri long wanfala smol namba wea bisnis save sevem evri wik.',
      'Disaedem wea fo kipim: seving grup, bank o tin wea lok.',
      'Statim seving pej: dei, hamas, totol.'],
    'Sevem mani evri wik an raetem long pej',
    'Lukim seving pej tugeta an ademap totol',
    'PB-SAV-02'),
  ]),
  card('PB-SAV-02', 'savings', 22, [
    'Before you borrow',
    signs('The owner is thinking of a loan to buy equipment or stock, or already struggles to repay one.', [
      'What would the loan pay for?',
      'How much extra profit would that bring each week?']),
    say('A loan only helps if the extra profit can pay it back. Let\'s check the numbers first, and talk to SRCA before signing anything.',
      'Ask the owner to compare the weekly repayment with the weekly extra profit, out loud.'),
    exercise(['the loan offer', 'calculator or phone', 'pen'], [
      'Write the weekly repayment.',
      'Write the extra profit the loan would bring each week.',
      'If the profit is not clearly bigger, agree to wait.'],
    'Talk to SRCA staff before signing any loan',
    'Ask what was decided about the loan and why',
    'PB-REC-04'),
  ], [
    'Bifoa iu kaonem mani',
    signs('Ona tingting fo tekem lon fo baem samting, o hem hard fo pem bak wanfala lon.', [
      'Lon bae pem fo wanem samting?',
      'Hamas ekstra profit nao bae kam evri wik?']),
    say('Lon hem helpem sapos ekstra profit save pem bak nomoa. Iumi lukim namba fastaem, an storim wetem SRCA bifoa iu sainim eni samting.',
      'Askem ona fo komperem pemen evri wik wetem ekstra profit evri wik.'),
    exercise(['pepa blong lon', 'kalkuleta o fon', 'pen'], [
      'Raetem pemen evri wik.',
      'Raetem ekstra profit wea lon bae givim evri wik.',
      'Sapos profit no big winim, agri fo wet.'],
    'Storim wetem SRCA bifoa iu sainim eni lon',
    'Askem wanem nao hem disaedem abaotem lon an waetem',
    'PB-REC-04'),
  ]),

  // ------------------------------------------------------------------- team
  card('PB-TEM-01', 'team', 23, [
    'Paying helpers fairly and on time',
    signs('Helpers leave, or family members work for free and lose interest.', [
      'Who helps in the business, and for how many hours?',
      'How and when are they paid?']),
    say('Clear, regular pay keeps good helpers. Pay is a cost of the business and belongs in the price.',
      'Ask the owner how wages change the cost of one item.'),
    exercise(['notebook', 'pen', 'calculator or phone'], [
      'List who helps, their hours and their pay.',
      'Agree a regular pay day.',
      'Add a week of wages to the cost of one item.'],
    'Pay helpers on the agreed day',
    'Ask whether pay day was kept and how the helpers feel',
    'PB-TEM-02'),
  ], [
    'Pem olketa helpa stret an long taem',
    signs('Helpa lusim waka, o famili waka fri an no laek moa.', [
      'Hu nao helpem bisnis, an hamas aoa?',
      'Hao an wanem taem nao olketa kasem pei?']),
    say('Klia an stret pei hem kipim gud helpa. Pei hem kost blong bisnis an hem mas stap long praes.',
      'Askem ona hao nao wages hem jenisim kost blong wanfala samting.'),
    exercise(['buk', 'pen', 'kalkuleta o fon'], [
      'Raetem hu nao helpem, hamas aoa an hamas pei.',
      'Agri long wanfala dei fo pei.',
      'Ademap wages blong wanfala wik long kost blong wanfala samting.'],
    'Pem olketa helpa long dei wea iu agri',
    'Askem sapos hem kipim dei fo pei an hao olketa helpa filim',
    'PB-TEM-02'),
  ]),
  card('PB-TEM-02', 'team', 24, [
    'Clear jobs and simple rules',
    signs('Everyone does a bit of everything, many people handle cash, and mistakes cannot be traced.', [
      'Who opens, buys stock and handles cash?',
      'What happened the last time money was short?']),
    say('When each person knows their job, and only one or two people handle cash, the business runs smoother.',
      'Ask the owner to name who is allowed to handle cash.'),
    exercise(['paper', 'pen'], [
      'List the main jobs in the business.',
      'Agree who does each one.',
      'Agree who may handle cash.',
      'Put the list where everyone can see it.'],
    'Keep to the job list and cash rule for two weeks',
    'Ask whether the cash counts matched since the rule started',
    'PB-REC-03'),
  ], [
    'Klia waka an isi rul',
    signs('Evriwan duim lelebet evri samting, plande pipol tasim mani, an iu no save hu nao mekem mistek.', [
      'Hu nao open, baem stok an tasim mani?',
      'Wanem nao hem kasem las taem mani hem sot?']),
    say('Taem evriwan save waka blong olketa, an wan o tufala nomoa tasim mani, bisnis hem ran gud.',
      'Askem ona fo talem hu nao save tasim mani.'),
    exercise(['pepa', 'pen'], [
      'Raetem olketa mein waka long bisnis.',
      'Agri hu nao duim evriwan.',
      'Agri hu nao save tasim mani.',
      'Putum list long ples wea evriwan lukim.'],
    'Folom waka list an rul fo mani fo tufala wik',
    'Askem sapos kaon blong mani hem stret start long taem rul hem stat',
    'PB-REC-03'),
  ]),

  // ------------------------------------------------------------ visit flow
  card('PB-VIS-01', 'visit_flow', 25, [
    'Starting a visit well',
    signs('The visit starts with advice before the agent knows how the business is going, or the last commitment is forgotten.', [
      'How has business been since my last visit?',
      'What did you try from last time, and how did it go?',
      'What is worrying you most this week?']),
    say('I\'m here to help with one thing today. Let\'s start with how things went since last time, then choose together what to work on.',
      'Ask the owner to say, in a few words, the one thing they most want help with today.'),
    exercise(['your notes from the last visit'], [
      'Greet the owner and ask how the business has been.',
      'Read out last visit\'s commitment and ask how it went.',
      'Praise what was done, even if only part.',
      'Agree one topic for today.'],
    'Choose one topic for today\'s visit',
    'Ask how the last commitment went before giving any new advice',
    'PB-VIS-02'),
  ], [
    'Statim visit long gud wei',
    signs('Visit hem stat wetem advaes bifoa eijen save hao bisnis hem go, o las promis hem lus.', [
      'Hao nao bisnis hem go start long las visit blong mi?',
      'Wanem nao iu traem from las taem, an hao nao hem go?',
      'Wanem nao hem wariim iu tumas long dis wik?']),
    say('Mi kam fo helpem wanfala samting tude. Iumi stat wetem hao nao samting hem go start las taem, then pikim tugeta wanem fo waka long hem.',
      'Askem ona fo talem long smol toktok wanfala samting wea hem laekem help moa tude.'),
    exercise(['nots blong iu from las visit'], [
      'Tok gud long ona an askem hao bisnis hem go.',
      'Ridim promis from las visit an askem hao hem go.',
      'Talem gud toktok fo wanem hem duim, nomata smol.',
      'Agri long wanfala samting fo tude.'],
    'Pikim wanfala samting fo visit tude',
    'Askem hao las promis hem go bifoa givim eni niu advaes',
    'PB-VIS-02'),
  ]),
  card('PB-VIS-02', 'visit_flow', 26, [
    'Finding the one thing to work on',
    signs('The owner has many problems and the visit tries to fix them all, so nothing gets done.', [
      'If one thing could change this month, what would it be?',
      'Which problem costs the most money?']),
    say('Let\'s pick just one thing for today. When it works, we\'ll move to the next.',
      'Ask the owner to repeat the one thing you agreed to work on today.'),
    exercise(['the field app (Coach, Find the right card)'], [
      'Open Coach and tap "Find the right card".',
      'Ask the five questions out loud and answer them with the owner.',
      'Open the card the first "yes" points to.',
      'If every answer is no, search the playbook together.'],
    'Work on the one card chosen today',
    'Ask whether the chosen card helped, and whether it is time for the next one',
    'PB-VIS-03'),
  ], [
    'Faendem wanfala samting fo waka long hem',
    signs('Ona garem plande problem an visit hem traem fo fiksim evriwan, so no eni samting hem finis.', [
      'Sapos wanfala samting save jenis long dis mans, wanem nao hem?',
      'Wanem problem nao hem lusim mani winim?']),
    say('Iumi pikim wanfala samting nomoa tude. Taem hem waka, iumi go long nekis wan.',
      'Askem ona fo talem moa wanfala samting wea iumi agri fo waka long hem tude.'),
    exercise(['field app (Coach, Find the right card)'], [
      'Openem Coach an tasim "Find the right card".',
      'Askem faevfala kwestin an ansarem wetem ona.',
      'Openem kad wea fes "yes" hem soem.',
      'Sapos evri ansa hem no, lukaotem plebuk tugeta.'],
    'Waka long wanfala kad wea iumi pikim tude',
    'Askem sapos kad hem helpem, an sapos hem taem fo nekis wan',
    'PB-VIS-03'),
  ]),
  card('PB-VIS-03', 'visit_flow', 27, [
    'Closing with one clear step',
    signs('The visit ends with "good luck" and no clear action, so the next visit starts from zero.', [
      'What will you do before I come back?',
      'When exactly will you do it?']),
    say('Before I go, let\'s agree one small thing you will do before my next visit. Small and certain is better than big and unsure.',
      'Ask the owner to say the commitment back in their own words, with a day.'),
    exercise(['the field app'], [
      'Agree one small action with a day or a number in it.',
      'Ask the owner to say it back.',
      'Tap "Record the commitment" on the card and check the note.',
      'Agree the date of the next visit.'],
    'Do the one agreed action before the next visit',
    'Read the recorded commitment and ask to see the result',
    'PB-VIS-04'),
  ], [
    'Finisim visit wetem wanfala klia step',
    signs('Visit hem finis wetem "gud lak" nomoa an no eni klia samting fo duim, so nekis visit hem stat moa from nating.', [
      'Wanem nao bae iu duim bifoa mi kam bak?',
      'Wanem dei nao bae iu duim?']),
    say('Bifoa mi go, iumi agri long wanfala smol samting wea bae iu duim bifoa nekis visit blong mi. Smol an siua hem beta winim big an no siua.',
      'Askem ona fo talem moa promis long toktok blong hem, wetem dei.'),
    exercise(['field app'], [
      'Agri long wanfala smol samting wetem dei o namba insaet.',
      'Askem ona fo talem moa.',
      'Tasim "Record the commitment" long kad an sekem not.',
      'Agri long dei blong nekis visit.'],
    'Duim wanfala samting wea iumi agri bifoa nekis visit',
    'Ridim promis wea iu raetem an askem fo lukim wanem hem kamaot',
    'PB-VIS-04'),
  ]),
  card('PB-VIS-04', 'visit_flow', 28, [
    'The follow-up visit',
    signs('The agent does not check what happened since last time, or the owner feels judged when it did not work.', [
      'Last time you agreed to do something. How did it go?',
      'What got in the way?']),
    say('Let\'s look at what happened, not who is to blame. If it worked, we build on it. If not, we make the step smaller.',
      'Ask the owner what they would do differently next time.'),
    exercise(['the visit note with last commitment'], [
      'Read last visit\'s commitment from your notes.',
      'Look at the result together: the page, the tin, the shelf.',
      'If it worked, praise it and open the next card.',
      'If not, agree a smaller version of the same step.'],
    'Do the next step, or the smaller version, before the next visit',
    'Compare this visit\'s result with the one before',
    'PB-VIS-01'),
  ], [
    'Visit fo folom ap',
    signs('Eijen no sekem wanem nao hem kasem start las taem, o ona filim olsem pipol jajim hem taem samting no waka.', [
      'Las taem iu agri fo duim wanfala samting. Hao nao hem go?',
      'Wanem nao hem blokem iu?']),
    say('Iumi lukim wanem nao hem kasem, no hu nao rong. Sapos hem waka, iumi bildim long hem. Sapos nomoa, iumi mekem step hem smol moa.',
      'Askem ona wanem nao hem bae duim difren nekis taem.'),
    exercise(['visit not wetem las promis'], [
      'Ridim promis from las visit long nots blong iu.',
      'Lukim wanem hem kamaot tugeta: pej, tin, self.',
      'Sapos hem waka, talem gud toktok an openem nekis kad.',
      'Sapos nomoa, agri long smol step blong semsem samting.'],
    'Duim nekis step, o smol wan, bifoa nekis visit',
    'Komperem wanem hem kamaot long dis visit wetem las wan',
    'PB-VIS-01'),
  ]),

  // --------------------------------------------------------- group sessions
  card('PB-GRP-01', 'group_sessions', 29, [
    'Running a short group session',
    signs('Several owners nearby share the same problem, and one-to-one visits can\'t reach them all.', [
      'Which owners near here have the same problem?',
      'When and where could they meet for under an hour?']),
    say('Let\'s bring a few owners together for one short session on one topic. People learn a lot from each other.',
      'Ask the host owner to say the topic, the place and the time.'),
    exercise(['one playbook card', 'paper', 'pens', 'a place to sit'], [
      'Pick one card as the topic and agree a place and time.',
      'In the session, read the "You\'ll see" part and ask who has seen it.',
      'Do the card\'s exercise in pairs.',
      'Each owner says one small step they will take.'],
    'Hold the session and write down each owner\'s step',
    'Ask each owner how their step went',
    'PB-GRP-02'),
  ], [
    'Ranem sot grup sesin',
    signs('Samfala ona kolsap garem semsem problem, an visit wan-wan no save kasem evriwan.', [
      'Wanem ona kolsap nao garem semsem problem?',
      'Wanem taem an wea nao olketa save mit fo ananit long wanfala aoa?']),
    say('Iumi tekem kam samfala ona tugeta fo wanfala sot sesin long wanfala samting. Pipol lanem plande from each other.',
      'Askem ona wea hostim fo talem samting fo storim, ples an taem.'),
    exercise(['wanfala plebuk kad', 'pepa', 'pen', 'ples fo sidaon'], [
      'Pikim wanfala kad an agri long ples an taem.',
      'Long sesin, ridim "You\'ll see" pat an askem hu nao lukim diswan.',
      'Duim waka blong kad long tu-tu.',
      'Evri ona talem wanfala smol step wea hem bae duim.'],
    'Ranem sesin an raetem step blong evri ona',
    'Askem evri ona hao step blong olketa hem go',
    'PB-GRP-02'),
  ]),
  card('PB-GRP-02', 'group_sessions', 30, [
    'Owners teaching owners',
    signs('One owner has solved a problem that others still have, but nobody has asked them to share it.', [
      'Who here has found a way that works?',
      'Would they be happy to show others?']),
    say('Owners often learn best from another owner who has done it. Let\'s ask the one who solved it to show the others.',
      'Ask the sharing owner to say their tip in three short steps.'),
    exercise(['the sharing owner\'s own example (page, tin, shelf)'], [
      'Ask the sharing owner to show what they do, step by step.',
      'Others ask questions.',
      'Each owner picks one part to copy this week.'],
    'Try the shared tip in their own business this week',
    'Ask each owner what they copied and what changed',
    'PB-VIS-04'),
  ], [
    'Ona tisim ona',
    signs('Wanfala ona hem fiksim problem wea nara ona garem yet, bat no eniwan askem hem fo serem.', [
      'Hu nao long hia hem faendem wei wea hem waka?',
      'Hem hapi fo soem nara pipol?']),
    say('Ona save lanem gud from nara ona wea hem duim finis. Iumi askem hem wea fiksim fo soem olketa nara.',
      'Askem ona wea serem fo talem tip blong hem long trifala sot step.'),
    exercise(['eksampol blong ona wea serem (pej, tin, self)'], [
      'Askem ona wea serem fo soem wanem hem duim, step bae step.',
      'Nara pipol askem kwestin.',
      'Evri ona pikim wanfala pat fo kopi long dis wik.'],
    'Traem tip long bisnis blong olketa seleva long dis wik',
    'Askem evri ona wanem olketa kopi an wanem hem jenis',
    'PB-VIS-04'),
  ]),
];

// The six cards v2 adds (the 24 before them already exist on RDS).
const NEW_CODES = ['PB-VIS-01', 'PB-VIS-02', 'PB-VIS-03', 'PB-VIS-04', 'PB-GRP-01', 'PB-GRP-02'];

module.exports = { CARDS, NEW_CODES, DRAFT, EXAMPLE };
