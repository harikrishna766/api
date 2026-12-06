import { locationRepository } from '../repositories/location.repository';
import { ApiError } from '../utils';

export interface LocationIds {
  state_id: number;
  district_id: number;
  city_id: number;
}

export interface ResolvedLocation extends LocationIds {
  state_name: string;
  district_name: string;
  city_name: string;
}

export const locationService = {
  /**
   * state, district and city must exist, be active and belong to each other.
   * Throws 400 with one error per bad field; returns the names for the response.
   */
  async assertLocation({ state_id, district_id, city_id }: LocationIds): Promise<ResolvedLocation> {
    const [state, district, city] = await Promise.all([
      locationRepository.findStateById(state_id),
      locationRepository.findDistrictById(district_id),
      locationRepository.findCityById(city_id),
    ]);
    const errors: Array<{ field: string; message: string }> = [];
    if (!state || state.status !== 'Active') errors.push({ field: 'state_id', message: 'state_id does not exist' });
    if (!district || district.status !== 'Active') {
      errors.push({ field: 'district_id', message: 'district_id does not exist' });
    } else if (state && district.state_id !== state.state_id) {
      errors.push({ field: 'district_id', message: 'district_id does not belong to the selected state' });
    }
    if (!city || city.status !== 'Active') {
      errors.push({ field: 'city_id', message: 'city_id does not exist' });
    } else if (district && city.district_id !== district.district_id) {
      errors.push({ field: 'city_id', message: 'city_id does not belong to the selected district' });
    }
    if (errors.length > 0 || !state || !district || !city) throw ApiError.badRequest('Validation failed', errors);
    return {
      state_id,
      district_id,
      city_id,
      state_name: state.state_name,
      district_name: district.district_name,
      city_name: city.city_name,
    };
  },

  async getStates() {
    const states = await locationRepository.listActiveStates();
    return states.map((s) => s.get({ plain: true }));
  },

  /** 404 when the state doesn't exist or is inactive, so a wrong id isn't mistaken for "no districts". */
  async getDistricts(stateId: number) {
    const state = await locationRepository.findStateById(stateId);
    if (!state || state.status !== 'Active') throw ApiError.notFound(`State ${stateId} not found`);
    const districts = await locationRepository.listActiveDistricts(stateId);
    return districts.map((d) => d.get({ plain: true }));
  },

  async getCities(districtId: number) {
    const district = await locationRepository.findDistrictById(districtId);
    if (!district || district.status !== 'Active') throw ApiError.notFound(`District ${districtId} not found`);
    const cities = await locationRepository.listActiveCities(districtId);
    return cities.map((c) => c.get({ plain: true }));
  },
};
