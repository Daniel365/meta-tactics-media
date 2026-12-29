import { Module } from '@nestjs/common';
import { BenchmarkController } from './benchmark.controller';
import { SectorMapService } from './sector-map.service';
import { AccountMonitorService } from './account-monitor.service';
import { BenchmarkCandidatesService } from './benchmark-candidates.service';
import { BenchmarkSnapshotService } from './benchmark-snapshot.service';
import { VideoIntelModule } from '../video-intel/video-intel.module';
import { BenchmarkIdentityService } from './benchmark-identity.service';
import { PipelineModule } from '../pipeline/pipeline.module';

@Module({
  imports: [VideoIntelModule, PipelineModule],
  controllers: [BenchmarkController],
  providers: [SectorMapService, AccountMonitorService, BenchmarkCandidatesService, BenchmarkSnapshotService, BenchmarkIdentityService],
  exports: [SectorMapService, AccountMonitorService, BenchmarkCandidatesService, BenchmarkSnapshotService, BenchmarkIdentityService],
})
export class BenchmarkModule {}
