// WikiTree API Client with retry logic and appId
export class WikiTreeAPI {
  constructor() {
    this.baseUrl = 'https://api.wikitree.com/api.php';
    this.appId = 'Sourcerer+';
    this.retryDelay = 2000;
    this.maxRetries = 3;
  }

  async apiCall(params, retries = this.maxRetries) {
    // Always add appId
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
      
      // Use nuclear=1 to get parents, children, siblings, and spouses
      const data = await this.apiCall({
        action: 'getPeople',
        keys: keys,
        fields: 'Id,Name,FirstName,LastNameAtBirth,LastNameCurrent,BirthDate,Father,Mother',
        nuclear: '1'  // This is the key parameter!
      });
      
      if (!data?.[0]?.people) {
        console.log('No people data returned');
        return [];
      }
      
      const allFamily = [];
      const seenIds = new Set();
      
      // Process each person and their nuclear family
      for (const [personKey, person] of Object.entries(data[0].people)) {
        if (!person || !person.Name) continue;
        
        // Determine relationship to original people
        let relation = 'Self';
        
        // Check if this person is related to one of the requested profiles
        for (const requestedId of wikitreeIds) {
          if (person.Name === requestedId) {
            relation = 'Self';
            break;
          }
          
          const requestedPerson = data[0].people[requestedId];
          if (requestedPerson) {
            // Check if parent
            if (person.Name === requestedPerson.Father || person.Name === requestedPerson.Mother) {
              relation = 'Parent';
              break;
            }
            
            // Check if child (requested person is parent of this person)
            if (requestedPerson.Name === person.Father || requestedPerson.Name === person.Mother) {
              relation = 'Child';
              break;
            }
            
            // Check if sibling (share parents)
            if ((person.Father && person.Father === requestedPerson.Father) ||
                (person.Mother && person.Mother === requestedPerson.Mother)) {
              relation = 'Sibling';
              break;
            }
            
            // If none of above, might be spouse (nuclear includes spouses)
            if (relation === 'Self' && person.Name !== requestedId) {
              relation = 'Spouse';
            }
          }
        }
        
        if (!seenIds.has(person.Name)) {
          seenIds.add(person.Name);
          allFamily.push({
            wikitreeId: person.Name,
            numericId: person.Id,
            relation: relation,
            firstName: person.FirstName || '',
            lastName: person.LastNameAtBirth || person.LastNameCurrent || '',
            birthDate: person.BirthDate || ''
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