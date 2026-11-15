<?php

namespace Tests\Feature;

use App\Models\Exam;
use App\Models\Post;
use App\Models\User;
use Database\Seeders\DemoSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

class DemoSeederTest extends TestCase
{
    use RefreshDatabase;

    public function test_creates_a_usable_demo_once(): void
    {
        $this->seed(DemoSeeder::class);
        $this->seed(DemoSeeder::class);  // second run changes nothing

        $nadia = User::query()->where('email', 'nadia@uninest.test')->firstOrFail();
        $this->assertTrue(Hash::check(DemoSeeder::PASSWORD, $nadia->password));
        $this->assertSame(4, User::query()->count());
        $this->assertSame(4, Post::query()->count());
        $this->assertSame(3, Exam::query()->count());

        $sorting = Exam::query()->where('title', 'Sorting algorithms speed quiz')->firstOrFail();
        $board = $this->actingAs($nadia)->getJson("/api/exams/{$sorting->id}/leaderboard")->assertOk()->json('data');
        $this->assertSame(['Nadia Rahman', 'Arif Hossain', 'Mim Akter'], array_column(array_column($board, 'user'), 'name'));
        $this->assertSame([10, 8, 8], array_column($board, 'score'));
    }

    public function test_refuses_to_run_in_production(): void
    {
        $this->app['env'] = 'production';
        $this->expectExceptionMessage('must not run in production');
        $this->app->call([new DemoSeeder, 'run']);  // db:seed itself already refuses in production; this checks the seeder's own guard
    }
}
