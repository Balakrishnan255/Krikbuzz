export const TEAMS = {
  'Mumbai Meteors': {
    batters: [
      'R. Sharma',
      'I. Kishan',
      'S. Yadav',
      'T. Varma',
      'H. Pandya',
      'T. David',
      'N. Wadhera',
      'P. Chawla',
      'G. Coetzee',
      'J. Bumrah',
      'A. Madhwal',
    ],
    bowlers: ['J. Bumrah', 'G. Coetzee', 'A. Madhwal', 'H. Pandya', 'P. Chawla'],
  },
  'Bengaluru Blasters': {
    batters: [
      'V. Kohli',
      'F. du Plessis',
      'R. Patidar',
      'G. Maxwell',
      'C. Green',
      'D. Karthik',
      'M. Lomror',
      'K. Sharma',
      'M. Siraj',
      'Y. Dayal',
      'L. Ferguson',
    ],
    bowlers: ['M. Siraj', 'Y. Dayal', 'L. Ferguson', 'C. Green', 'G. Maxwell'],
  },
};

export function getTeamRoster(teamName) {
  return TEAMS[teamName] || TEAMS['Mumbai Meteors'];
}
