/**
 * @author Edgar Butwilowski
 * @copyright Copyright (c) Fachstelle Geoinformation Winterthur. All rights reserved.
 */
import { ComponentFixture, TestBed } from '@angular/core/testing';

import { EditActivityMapComponent } from './edit-activity-map.component';
import { HttpClientTestingModule } from '@angular/common/http/testing';
import { MatSnackBarModule } from '@angular/material/snack-bar';
import Feature from 'ol/Feature';
import { Point, Polygon } from 'ol/geom';
import VectorSource from 'ol/source/Vector';
import VectorLayer from 'ol/layer/Vector';
import { RoadWorkActivityFeature } from 'src/model/road-work-activity-feature';
import { RoadworkPolygon } from 'src/model/road-work-polygon';

describe('EditActivityMapComponent', () => {
  let component: EditActivityMapComponent;
  let fixture: ComponentFixture<EditActivityMapComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [HttpClientTestingModule,
        MatSnackBarModule
      ],
      declarations: [ EditActivityMapComponent ]
    })
    .compileComponents();
  });

  beforeEach(() => {
    fixture = TestBed.createComponent(EditActivityMapComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});


describe('EditActivityMapComponent geometry copy (#732)', () => {
  let component: EditActivityMapComponent;
  let hits: jasmine.Spy;
  let small: Feature<Polygon>;
  let large: Feature<Polygon>;

  beforeEach(() => {
    // Isolate geometry selection from the map renderer, network and Angular view.
    component = Object.create(EditActivityMapComponent.prototype);
    hits = jasmine.createSpy('getFeaturesAtPixel');
    component.map = { getFeaturesAtPixel: hits } as unknown as EditActivityMapComponent['map'];
    component.roadWorkNeedLayer = new VectorLayer({ source: new VectorSource() });
    component.isInCopyExistingMode = true;
    component.copyCandidates = [];
    component.userDrawSource = new VectorSource();
    component.roadWorkActivityFeat = new RoadWorkActivityFeature();
    component.roadWorkActivityFeat.properties.isEditingAllowed = true;
    spyOn(component, 'endEditing');
    large = new Feature(new Polygon([[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]]));
    small = new Feature(new Polygon([[[1, 1], [2, 1], [2, 2], [1, 2], [1, 1]]]));
  });

  it('lists both polygons in area order, without automatically saving the upper one', () => {
    hits.and.returnValue([large, small, small, new Feature(new Point([1, 1]))]);
    component['findCopyCandidates']([5, 5]);
    expect(component.copyCandidates).toEqual([small, large]);
    expect(component.endEditing).not.toHaveBeenCalled();
  });

  it('copies the explicitly chosen smaller polygon, not the upper polygon', () => {
    hits.and.returnValue([large, small]);
    component['findCopyCandidates']([5, 5]);
    component.copyCandidate(small);
    const copied = component.userDrawSource.getFeatures()[0].getGeometry() as Polygon;
    expect(copied).not.toBe(small.getGeometry());
    expect(copied.getCoordinates()).toEqual(small.getGeometry()!.getCoordinates());
    expect(component.roadWorkActivityFeat!.geometry)
      .toEqual(RoadworkPolygon.convertFromOlPolygon(small.getGeometry()!));
    expect(component.endEditing).toHaveBeenCalledOnceWith('save');
  });

  it('clears candidates on an empty map click and rejects stale choices', () => {
    hits.and.returnValue([small]);
    component['findCopyCandidates']([5, 5]);
    hits.and.returnValue([]);
    component['findCopyCandidates']([0, 0]);
    component.copyCandidate(small);
    expect(component.copyCandidates).toEqual([]);
    expect(component.endEditing).not.toHaveBeenCalled();
  });

  it('does not copy without editing permission or after leaving copy mode', () => {
    component.copyCandidates = [small];
    component.roadWorkActivityFeat!.properties.isEditingAllowed = false;
    component.copyCandidate(small);
    component.roadWorkActivityFeat!.properties.isEditingAllowed = true;
    component.isInCopyExistingMode = false;
    component.copyCandidate(small);
    expect(component.endEditing).not.toHaveBeenCalled();
  });
});
