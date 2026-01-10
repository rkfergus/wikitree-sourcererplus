// WikiTree API Client with retry logic and appId
export class WikiTreeAPI {
  constructor() {
    this.baseUrl = 'https://api.wikitree.com/api.php';
    this.appId = 'WikiTree_Sourcerer_Plus';
    this.retryDelay = 2000;
    this.maxRetries = 3;
  }

  async apiCall(params, retries = this.maxRetries) {
    params.appId = this.appId;
    
    const url = `${this.baseUrl}?${new URLSearchParams(params)}`;
    
    for (let attempt = 1; attempt <= retries; attempt++) {
      try {
        const response = await fetch(url);
        
        if (response.status === 429) {
          console.log(`Rate limited (attempt ${attempt}/${retries})`);
          if (attempt < retries) {
            await this.delay(this.retryDelay * attempt);
            continue;
          }
          throw new Error('Rate limited by WikiTree API');
        }
        
        if (!response.ok) {
          throw new Error(`API error: ${response.status}`);
        }
        
        return await response.json();
      } catch (err) {
        if (attempt === retries) throw err;
        console.log(`API attempt ${attempt} failed:`, err.message);
        await this.delay(this.retryDelay * attempt);
      }
    }
  }

  async getNumericId(wikitreeId, existingNumericId = null) {
    if (existingNumericId) return existingNumericId;
    
    try {
      const data = await this.apiCall({
        action: 'getPerson',
        key: wikitreeId,
        fields: 'Id'
      });
      
      if (data?.[0]?.person?.Id) {
        return data[0].person.Id;
      }
      throw new Error('Profile not found');
    } catch (err) {
      console.error('Failed to get numeric ID for', wikitreeId, err);
      throw err;
    }
  }

  async fetchFamiliesWithNuclear(wikitreeIds) {
    if (!wikitreeIds || wikitreeIds.length === 0) return [];
    
    try {
      const keys = wikitreeIds.join(',');
      console.log('Fetching nuclear families for:', keys);
      
      const data = await this.apiCall({
        action: 'getPeople',
        keys: keys,
        fields: 'Id,Name,FirstName,LastNameAtBirth,LastNameCurrent,BirthDate,DeathDate,Father,Mother',
        nuclear: '1'
      });
      
      if (!data?.[0]?.people) {
        console.log('No people data returned');
        return [];
      }
      
      const allFamily = [];
      const seenIds = new Set();
      const requestedIds = new Set(wikitreeIds);
      
      // First pass: identify relationships
      const parentOf = new Map(); // child -> [parents]
      const childOf = new Map();  // parent -> [children]
      
      for (const [personKey, person] of Object.entries(data[0].people)) {
        if (!person || !person.Name) continue;
        
        if (person.Father) {
          if (!parentOf.has(person.Name)) parentOf.set(person.Name, []);
          parentOf.get(person.Name).push(person.Father);
          
          if (!childOf.has(person.Father)) childOf.set(person.Father, []);
          childOf.get(person.Father).push(person.Name);
        }
        
        if (person.Mother) {
          if (!parentOf.has(person.Name)) parentOf.set(person.Name, []);
          parentOf.get(person.Name).push(person.Mother);
          
          if (!childOf.has(person.Mother)) childOf.set(person.Mother, []);
          childOf.get(person.Mother).push(person.Name);
        }
      }
      
      // Second pass: build family list with correct relationships
      for (const [personKey, person] of Object.entries(data[0].people)) {
        if (!person || !person.Name) continue;
        if (seenIds.has(person.Name)) continue;
        
        let relation = 'Related';
        
        if (requestedIds.has(person.Name)) {
          relation = 'Self';
        } else {
          // Check relationship to each requested profile
          for (const requestedId of wikitreeIds) {
            // Is this person a parent of requested?
            const requestedParents = parentOf.get(requestedId) || [];
            if (requestedParents.includes(person.Name)) {
              // Determine father or mother
              const requestedPerson = data[0].people[requestedId];
              if (requestedPerson?.Father === person.Name) {
                relation = 'Father';
              } else if (requestedPerson?.Mother === person.Name) {
                relation = 'Mother';
              } else {
                relation = 'Parent';
              }
              break;
            }
            
            // Is this person a child of requested?
            const requestedChildren = childOf.get(requestedId) || [];
            if (requestedChildren.includes(person.Name)) {
              relation = 'Child';
              break;
            }
            
            // Is this person a sibling of requested?
            const personParents = parentOf.get(person.Name) || [];
            const reqParents = parentOf.get(requestedId) || [];
            const sharedParent = personParents.some(p => reqParents.includes(p));
            if (sharedParent && !requestedIds.has(person.Name)) {
              relation = 'Sibling';
              break;
            }
            
            // Spouse detection: shares children with requested
            const personChildren = childOf.get(person.Name) || [];
            const reqChildren = childOf.get(requestedId) || [];
            const sharedChild = personChildren.some(c => reqChildren.includes(c));
            if (sharedChild && relation === 'Related') {
              relation = 'Spouse';
              break;
            }
          }
        }
        
        seenIds.add(person.Name);
        
        const birthYear = person.BirthDate ? person.BirthDate.substring(0, 4) : '';
        const deathYear = person.DeathDate ? person.DeathDate.substring(0, 4) : '';
        
        allFamily.push({
          wikitreeId: person.Name,
          numericId: person.Id,
          relation: relation,
          firstName: person.FirstName || '',
          lastName: person.LastNameAtBirth || person.LastNameCurrent || '',
          birthDate: person.BirthDate || '',
          deathDate: person.DeathDate || '',
          birthYear: birthYear !== '0000' ? birthYear : '',
          deathYear: deathYear !== '0000' ? deathYear : ''
        });
      }
      
      console.log('Total family members found:', allFamily.length);
      return allFamily;
    } catch (err) {
      console.error('Error fetching families:', err);
      return [];
    }
  }

  delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}