// Profile matching logic
export class ProfileMatcher {
  constructor() {
    this.nicknames = {
      'william': ['will', 'bill', 'billy', 'wm', 'willie'],
      'elizabeth': ['eliza', 'beth', 'betty', 'liz', 'lizzie', 'eliz', 'bessie'],
      'james': ['jim', 'jimmy', 'jas', 'jamie'],
      'john': ['jack', 'johnny', 'jno', 'jon'],
      'robert': ['rob', 'bob', 'bobby', 'robbie', 'robt'],
      'richard': ['rick', 'dick', 'richie', 'rich'],
      'margaret': ['maggie', 'meg', 'peggy', 'marge', 'margie', 'marg'],
      'catherine': ['kate', 'katie', 'kitty', 'cathy', 'katy', 'katherine', 'katharine'],
      'thomas': ['tom', 'tommy', 'thos'],
      'henry': ['harry', 'hal', 'hank'],
      'edward': ['ed', 'eddie', 'ted', 'teddy', 'ned', 'edw'],
      'charles': ['charlie', 'chuck', 'chas'],
      'joseph': ['joe', 'joey', 'jos'],
      'george': ['geo'],
      'samuel': ['sam', 'sammy', 'saml'],
      'loveday': ['lovedy'],
      'ellen': ['ellie', 'ella', 'helen', 'nellie'],
      'jane': ['jenny', 'jean', 'janie'],
      'mary': ['marie', 'molly', 'polly', 'maria', 'mamie'],
      'ann': ['anna', 'anne', 'annie', 'nan', 'nancy'],
      'sarah': ['sally', 'sara', 'sadie'],
      'frances': ['fanny', 'frannie', 'frank'],
      'amelia': ['amy', 'milly', 'millie', 'emily']
    };
  }

  calculateScore(householdMember, familyMember) {
    let score = 0;
    let factors = 0;
    
    // Relationship matching
    if (householdMember.relationship && familyMember.relation) {
      factors++;
      if (this.relationshipsMatch(householdMember.relationship, familyMember.relation)) {
        score += 1;
      }
    }
    
    // Name matching
    if (householdMember.firstName && familyMember.firstName) {
      factors++;
      score += this.fuzzyMatch(householdMember.firstName, familyMember.firstName);
    }
    
    if (householdMember.lastName && familyMember.lastName) {
      factors++;
      score += this.fuzzyMatch(householdMember.lastName, familyMember.lastName);
    }
    
    // Birth year matching
    if (householdMember.birthYear && familyMember.birthDate) {
      factors++;
      const familyYear = parseInt(familyMember.birthDate.substring(0, 4));
      if (!isNaN(familyYear)) {
        const yearDiff = Math.abs(householdMember.birthYear - familyYear);
        if (yearDiff <= 1) score += 1;
        else if (yearDiff <= 3) score += 0.7;
        else if (yearDiff <= 5) score += 0.4;
      }
    }
    
    return factors > 0 ? score / factors : 0;
  }

  relationshipsMatch(household, family) {
    const hRel = household.toLowerCase();
    const fRel = family.toLowerCase();
    
    const matches = {
      'head': ['self'],
      'wife': ['spouse'],
      'husband': ['spouse'],
      'son': ['child'],
      'daughter': ['child'],
      'mother': ['parent'],
      'father': ['parent'],
      'brother': ['sibling'],
      'sister': ['sibling']
    };
    
    return hRel === fRel || (matches[hRel] && matches[hRel].includes(fRel));
  }

  fuzzyMatch(str1, str2) {
    if (!str1 || !str2) return 0;
    
    const s1 = str1.toLowerCase().trim();
    const s2 = str2.toLowerCase().trim();
    
    if (s1 === s2) return 1;
    if (s1.includes(s2) || s2.includes(s1)) return 0.9;
    
    // Check nicknames
    for (const [full, nicks] of Object.entries(this.nicknames)) {
      if ((s1 === full && nicks.includes(s2)) || 
          (s2 === full && nicks.includes(s1)) ||
          (nicks.includes(s1) && nicks.includes(s2))) {
        return 0.85;
      }
    }
    
    // Levenshtein distance
    return this.levenshteinSimilarity(s1, s2);
  }

  levenshteinSimilarity(s1, s2) {
    const matrix = [];
    for (let i = 0; i <= s1.length; i++) {
      matrix[i] = [i];
    }
    for (let j = 0; j <= s2.length; j++) {
      matrix[0][j] = j;
    }
    for (let i = 1; i <= s1.length; i++) {
      for (let j = 1; j <= s2.length; j++) {
        const cost = s1[i-1] === s2[j-1] ? 0 : 1;
        matrix[i][j] = Math.min(
          matrix[i-1][j] + 1,
          matrix[i][j-1] + 1,
          matrix[i-1][j-1] + cost
        );
      }
    }
    
    const maxLen = Math.max(s1.length, s2.length);
    return maxLen > 0 ? 1 - (matrix[s1.length][s2.length] / maxLen) : 1;
  }
}