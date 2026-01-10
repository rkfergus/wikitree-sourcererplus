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
      
      for (const [personKey, person] of Object.entries(data[0].people)) {
        if (!person || !person.Name) continue;
        
        let relation = 'Related';
        
        if (requestedIds.has(person.Name)) {
          relation = 'Self';
        } else {
          // Determine relationship
          for (const requestedId of wikitreeIds) {
            const requestedPerson = data[0].people[requestedId];
            if (!requestedPerson) continue;
            
            if (person.Name === requestedPerson.Father) {
              relation = 'Father';
              break;
            }
            if (person.Name === requestedPerson.Mother) {
              relation = 'Mother';
              break;
            }
            if (requestedPerson.Name === person.Father || requestedPerson.Name === person.Mother) {
              relation = 'Child';
              break;
            }
            if ((person.Father && person.Father === requestedPerson.Father) ||
                (person.Mother && person.Mother === requestedPerson.Mother)) {
              if (!requestedIds.has(person.Name)) {
                relation = 'Sibling';
                break;
              }
            }
          }
          
          if (relation === 'Related') {
            // Likely a spouse
            relation = 'Spouse';
          }
        }
        
        if (!seenIds.has(person.Name)) {
          seenIds.add(person.Name);
          
          // Parse birth/death years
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
            birthYear: birthYear,
            deathYear: deathYear
          });
        }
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