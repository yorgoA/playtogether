// The house rules for each rank, shared by the server and the screens. `rule` is shown on the TV to the whole
// table; `phone` speaks to the one player reading it, who may or may not have drawn the card.
type Rule = { title: string; rule: string; phone: (mine: boolean, drawer: string) => string };
export const kingsRules: Record<string, Rule> = {
  A: {
    title: 'Waterfall',
    rule: 'Everyone drinks. Nobody stops before the player on their right does.',
    phone: () => 'Start drinking with everyone. Don’t stop before the player on your right does.',
  },
  '2': {
    title: 'You',
    rule: 'Whoever drew picks someone to drink.',
    phone: (mine, drawer) => (mine ? 'Pick someone to drink.' : drawer + ' picks someone to drink.'),
  },
  '3': {
    title: 'Me',
    rule: 'Whoever drew drinks.',
    phone: (mine, drawer) => (mine ? 'You drink.' : drawer + ' drinks.'),
  },
  '4': {
    title: 'Floor',
    rule: 'Everyone taps their phone 5 times. The slowest drinks.',
    phone: () => 'Tap your phone 5 times, as fast as you can. The slowest drinks.',
  },
  '5': {
    title: 'Guys',
    rule: 'All the guys drink.',
    phone: () => 'If you’re a guy, you drink. Tap below once you have.',
  },
  '6': {
    title: 'Girls',
    rule: 'All the girls drink.',
    phone: () => 'If you’re a girl, you drink. Tap below once you have.',
  },
  '7': {
    title: 'Heaven',
    rule: 'Everyone traces the S on their phone. The slowest or messiest drinks.',
    phone: () => 'Trace the S without leaving the lines. Be quick and neat: the slowest or messiest drinks.',
  },
  '8': {
    title: 'Mate',
    rule: 'Whoever drew chooses a drinking mate. When one of them drinks, so does the other.',
    phone: (mine, drawer) =>
      mine
        ? 'Choose a drinking mate. When one of you drinks, so does the other.'
        : drawer + ' chooses a drinking mate. If it’s you, drink whenever they do.',
  },
  '9': {
    title: 'Rhyme',
    rule: 'Say a word and go around rhyming it. First to fail drinks.',
    phone: (mine, drawer) =>
      mine
        ? 'Say a word. Everyone goes around rhyming it. First to fail drinks.'
        : 'Rhyme the word ' + drawer + ' says when it’s your go. If you fail first, you drink.',
  },
  T: {
    title: 'Category',
    rule: 'Name a category and go around the table. First to fail drinks.',
    phone: (mine, drawer) =>
      mine
        ? 'Name a category. Everyone goes around naming something in it. First to fail drinks.'
        : 'Name something in ' + drawer + '’s category when it’s your go. If you fail first, you drink.',
  },
  J: {
    title: 'Never have I ever',
    rule: 'Say something you have never done. Anyone who has, drinks.',
    phone: (mine, drawer) =>
      mine
        ? 'Say something you have never done. Anyone who has, drinks.'
        : 'If you have done what ' + drawer + ' says, you drink. Tap below once you have.',
  },
  Q: {
    title: 'Question master',
    rule: 'Until the next queen, anyone who answers the question master’s questions drinks.',
    phone: (mine, drawer) =>
      mine
        ? 'You’re the question master until the next queen. Anyone who answers your questions drinks.'
        : drawer + ' is the question master. Don’t answer their questions, or you drink.',
  },
  K: {
    title: 'King’s cup',
    rule: 'Pour into the cup and make a house rule. The fourth king drinks it all.',
    phone: (mine, drawer) =>
      mine
        ? 'Pour some of your drink into the cup and make a house rule.'
        : drawer + ' pours into the cup and makes a house rule. The fourth king drinks it all.',
  },
};
export const cupSips = 4;
