import { MstCity, MstDistrict, MstState } from '../models';

export const locationRepository = {
  findStateById(stateId: number): Promise<MstState | null> {
    return MstState.findByPk(stateId, { attributes: ['state_id', 'state_name', 'status'] });
  },

  findDistrictById(districtId: number): Promise<MstDistrict | null> {
    return MstDistrict.findByPk(districtId, { attributes: ['district_id', 'state_id', 'district_name', 'status'] });
  },

  findCityById(cityId: number): Promise<MstCity | null> {
    return MstCity.findByPk(cityId, { attributes: ['city_id', 'state_id', 'district_id', 'city_name', 'status'] });
  },

  listActiveStates(): Promise<MstState[]> {
    return MstState.findAll({
      attributes: ['state_id', 'state_name', 'state_type', 'lgd_code'],
      where: { status: 'Active' },
      order: [['state_name', 'ASC']],
    });
  },

  listActiveDistricts(stateId: number): Promise<MstDistrict[]> {
    return MstDistrict.findAll({
      attributes: ['district_id', 'state_id', 'district_name', 'lgd_code'],
      where: { state_id: stateId, status: 'Active' },
      order: [['district_name', 'ASC']],
    });
  },

  listActiveCities(districtId: number): Promise<MstCity[]> {
    return MstCity.findAll({
      attributes: ['city_id', 'state_id', 'district_id', 'city_name'],
      where: { district_id: districtId, status: 'Active' },
      order: [['city_name', 'ASC']],
    });
  },
};
